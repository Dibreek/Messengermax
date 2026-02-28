import eventlet
eventlet.monkey_patch()

import os
import time
import sqlite3
from flask import Flask, render_template, request, jsonify, g, send_from_directory
from flask_socketio import SocketIO, emit, join_room
from flask_caching import Cache
from config import Config
from models import get_db, close_db, init_db
from auth import hash_password, check_password, generate_token, login_required, decode_token

app = Flask(__name__)
app.config.from_object(Config)
app.teardown_appcontext(close_db)

# Папки для загрузок
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
AVATAR_FOLDER = os.path.join(app.config['UPLOAD_FOLDER'], 'avatars')
os.makedirs(AVATAR_FOLDER, exist_ok=True)

@app.before_request
def before_request():
    if not hasattr(g, 'db'):
        g.db = get_db()
        init_db()

cache = Cache(app)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode='eventlet')

# ---------- Раздача файлов ----------
@app.route('/uploads/<filename>')
def uploaded_file(filename):
    return send_from_directory(app.config['UPLOAD_FOLDER'], filename)

@app.route('/uploads/avatars/<filename>')
def uploaded_avatar(filename):
    return send_from_directory(AVATAR_FOLDER, filename)

# ---------- Главная ----------
@app.route('/')
def index():
    return render_template('index.html')

# ---------- Регистрация / Логин ----------
@app.route('/api/register', methods=['POST'])
def register():
    data = request.get_json()
    username = data.get('username')
    password = data.get('password')
    if not username or not password:
        return jsonify({'error': 'Username and password required'}), 400
    db = get_db()
    try:
        hashed = hash_password(password)
        cursor = db.execute('INSERT INTO users (username, password) VALUES (?, ?)', (username, hashed))
        db.commit()
        user_id = cursor.lastrowid
        token = generate_token(user_id)
        return jsonify({'token': token, 'user_id': user_id, 'username': username})
    except sqlite3.IntegrityError:
        return jsonify({'error': 'Username already exists'}), 400

@app.route('/api/login', methods=['POST'])
def login():
    data = request.get_json()
    username = data.get('username')
    password = data.get('password')
    db = get_db()
    user = db.execute('SELECT * FROM users WHERE username = ?', (username,)).fetchone()
    if not user or not check_password(password, user['password']):
        return jsonify({'error': 'Invalid credentials'}), 401
    token = generate_token(user['id'])
    return jsonify({'token': token, 'user_id': user['id'], 'username': user['username']})

# ---------- Пользователи (кроме себя) ----------
@app.route('/api/users', methods=['GET'])
@login_required
def get_users():
    db = get_db()
    users = db.execute('SELECT id, username, avatar FROM users WHERE id != ?', (request.user_id,)).fetchall()
    return jsonify([dict(u) for u in users])

# ---------- Профиль пользователя ----------
@app.route('/api/users/<int:user_id>/profile', methods=['GET'])
@login_required
def get_user_profile(user_id):
    db = get_db()
    user = db.execute('SELECT id, username, avatar, bio, created_at FROM users WHERE id = ?', (user_id,)).fetchone()
    if not user:
        return jsonify({'error': 'User not found'}), 404
    return jsonify(dict(user))

# ---------- Загрузка аватара ----------
@app.route('/api/users/profile/avatar', methods=['POST'])
@login_required
def upload_avatar():
    if 'avatar' not in request.files:
        return jsonify({'error': 'No file provided'}), 400
    file = request.files['avatar']
    if file.filename == '':
        return jsonify({'error': 'Empty file'}), 400
    ext = file.filename.rsplit('.', 1)[-1].lower()
    if ext not in ['jpg', 'jpeg', 'png', 'gif']:
        return jsonify({'error': 'Invalid image format'}), 400
    filename = f"avatar_{request.user_id}_{int(time.time())}.{ext}"
    filepath = os.path.join(AVATAR_FOLDER, filename)
    file.save(filepath)
    avatar_url = f"/uploads/avatars/{filename}"
    db = get_db()
    db.execute('UPDATE users SET avatar = ? WHERE id = ?', (avatar_url, request.user_id))
    db.commit()
    return jsonify({'avatar': avatar_url})

# ---------- Личные сообщения (с пагинацией) ----------
@app.route('/api/messages/<int:user_id>', methods=['GET'])
@login_required
def get_messages(user_id):
    page = request.args.get('page', 1, type=int)
    per_page = 50
    offset = (page - 1) * per_page
    db = get_db()
    messages = db.execute('''
        SELECT * FROM messages 
        WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
        AND deleted = 0
        ORDER BY timestamp DESC
        LIMIT ? OFFSET ?
    ''', (request.user_id, user_id, user_id, request.user_id, per_page, offset)).fetchall()
    # Помечаем прочитанными
    db.execute('''
        UPDATE messages SET is_read = 1 
        WHERE sender_id = ? AND receiver_id = ? AND is_read = 0
    ''', (user_id, request.user_id))
    db.commit()
    messages = list(reversed([dict(msg) for msg in messages]))
    return jsonify(messages)

# ---------- Редактирование сообщения ----------
@app.route('/api/messages/<int:message_id>', methods=['PUT'])
@login_required
def edit_message(message_id):
    data = request.get_json()
    new_content = data.get('content')
    if not new_content:
        return jsonify({'error': 'New content required'}), 400
    db = get_db()
    message = db.execute('SELECT * FROM messages WHERE id = ? AND sender_id = ? AND deleted = 0', 
                         (message_id, request.user_id)).fetchone()
    if not message:
        return jsonify({'error': 'Message not found or permission denied'}), 404
    db.execute('UPDATE messages SET content = ?, edited = 1 WHERE id = ?', (new_content, message_id))
    db.commit()
    updated = db.execute('SELECT * FROM messages WHERE id = ?', (message_id,)).fetchone()
    if updated['group_id']:
        socketio.emit('message_updated', dict(updated), room=f'group_{updated["group_id"]}')
    else:
        socketio.emit('message_updated', dict(updated), room=f'user_{updated["receiver_id"]}')
        socketio.emit('message_updated', dict(updated), room=f'user_{updated["sender_id"]}')
    return jsonify(dict(updated))

# ---------- Удаление сообщения (мягкое) ----------
@app.route('/api/messages/<int:message_id>', methods=['DELETE'])
@login_required
def delete_message(message_id):
    db = get_db()
    message = db.execute('SELECT * FROM messages WHERE id = ? AND sender_id = ? AND deleted = 0', 
                         (message_id, request.user_id)).fetchone()
    if not message:
        return jsonify({'error': 'Message not found or permission denied'}), 404
    db.execute('UPDATE messages SET deleted = 1, content = "Сообщение удалено" WHERE id = ?', (message_id,))
    db.commit()
    updated = db.execute('SELECT * FROM messages WHERE id = ?', (message_id,)).fetchone()
    if updated['group_id']:
        socketio.emit('message_deleted', dict(updated), room=f'group_{updated["group_id"]}')
    else:
        socketio.emit('message_deleted', dict(updated), room=f'user_{updated["receiver_id"]}')
        socketio.emit('message_deleted', dict(updated), room=f'user_{updated["sender_id"]}')
    return jsonify({'success': True})

# ---------- Группы ----------
@app.route('/api/groups', methods=['POST'])
@login_required
def create_group():
    data = request.get_json()
    name = data.get('name')
    if not name:
        return jsonify({'error': 'Group name required'}), 400
    db = get_db()
    cursor = db.execute('INSERT INTO groups (name, created_by) VALUES (?, ?)', (name, request.user_id))
    group_id = cursor.lastrowid
    db.execute('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', (group_id, request.user_id))
    db.commit()
    return jsonify({'id': group_id, 'name': name, 'created_by': request.user_id})

@app.route('/api/groups', methods=['GET'])
@login_required
def get_groups():
    db = get_db()
    groups = db.execute('''
        SELECT g.* FROM groups g
        JOIN group_members gm ON g.id = gm.group_id
        WHERE gm.user_id = ?
    ''', (request.user_id,)).fetchall()
    return jsonify([dict(g) for g in groups])

@app.route('/api/groups/<int:group_id>/members', methods=['POST'])
@login_required
def add_member(group_id):
    data = request.get_json()
    user_id = data.get('user_id')
    if not user_id:
        return jsonify({'error': 'user_id required'}), 400
    db = get_db()
    group = db.execute('SELECT * FROM groups WHERE id = ?', (group_id,)).fetchone()
    if not group or group['created_by'] != request.user_id:
        return jsonify({'error': 'Permission denied'}), 403
    try:
        db.execute('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', (group_id, user_id))
        db.commit()
        return jsonify({'success': True})
    except sqlite3.IntegrityError:
        return jsonify({'error': 'User already in group'}), 400

@app.route('/api/groups/<int:group_id>/messages', methods=['GET'])
@login_required
def get_group_messages(group_id):
    db = get_db()
    member = db.execute('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?', (group_id, request.user_id)).fetchone()
    if not member:
        return jsonify({'error': 'Access denied'}), 403
    page = request.args.get('page', 1, type=int)
    per_page = 50
    offset = (page - 1) * per_page
    messages = db.execute('''
        SELECT m.*, u.username as sender_name FROM messages m
        JOIN users u ON m.sender_id = u.id
        WHERE m.group_id = ? AND m.deleted = 0
        ORDER BY m.timestamp DESC
        LIMIT ? OFFSET ?
    ''', (group_id, per_page, offset)).fetchall()
    messages = list(reversed([dict(msg) for msg in messages]))
    return jsonify(messages)

@app.route('/api/groups/<int:group_id>', methods=['DELETE'])
@login_required
def delete_group(group_id):
    db = get_db()
    group = db.execute('SELECT * FROM groups WHERE id = ? AND created_by = ?', (group_id, request.user_id)).fetchone()
    if not group:
        return jsonify({'error': 'Group not found or permission denied'}), 404
    # Удаляем все сообщения группы
    db.execute('DELETE FROM messages WHERE group_id = ?', (group_id,))
    # Удаляем участников
    db.execute('DELETE FROM group_members WHERE group_id = ?', (group_id,))
    # Удаляем группу
    db.execute('DELETE FROM groups WHERE id = ?', (group_id,))
    db.commit()
    socketio.emit('group_deleted', {'group_id': group_id}, room=f'group_{group_id}')
    return jsonify({'success': True})

# ---------- Отправка сообщения (текст или файл) ----------
@app.route('/api/messages', methods=['POST'])
@login_required
def send_message():
    if 'file' in request.files:
        file = request.files['file']
        if file.filename == '':
            return jsonify({'error': 'Empty file'}), 400
        filename = f"{int(time.time())}_{file.filename}"
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)
        content = f"/uploads/{filename}"
        receiver_id = request.form.get('receiver_id', type=int)
        group_id = request.form.get('group_id', type=int)
    else:
        data = request.get_json()
        receiver_id = data.get('receiver_id')
        group_id = data.get('group_id')
        content = data.get('content')
        if not content:
            return jsonify({'error': 'content required'}), 400

    if not receiver_id and not group_id:
        return jsonify({'error': 'receiver_id or group_id required'}), 400

    db = get_db()
    if group_id:
        member = db.execute('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?', (group_id, request.user_id)).fetchone()
        if not member:
            return jsonify({'error': 'You are not a member of this group'}), 403

    cursor = db.execute('''
        INSERT INTO messages (sender_id, receiver_id, group_id, content) 
        VALUES (?, ?, ?, ?)
    ''', (request.user_id, receiver_id, group_id, content))
    db.commit()
    message_id = cursor.lastrowid
    message = db.execute('SELECT * FROM messages WHERE id = ?', (message_id,)).fetchone()
    
    if group_id:
        socketio.emit('new_group_message', dict(message), room=f'group_{group_id}')
    else:
        socketio.emit('new_message', dict(message), room=f'user_{receiver_id}')
        socketio.emit('message_sent', dict(message), room=f'user_{request.user_id}')
    
    return jsonify(dict(message))

# ---------- WebSocket ----------
@socketio.on('connect')
def handle_connect():
    token = request.args.get('token')
    if token:
        user_id = decode_token(token)
        if user_id:
            join_room(f'user_{user_id}')
            db = get_db()
            groups = db.execute('SELECT group_id FROM group_members WHERE user_id = ?', (user_id,)).fetchall()
            for g in groups:
                join_room(f'group_{g["group_id"]}')
            cache.set(f'online_{user_id}', True, timeout=60)
            emit('connected', {'user_id': user_id})

@socketio.on('send_message')
def handle_send_message(data):
    token = data.get('token')
    receiver_id = data.get('receiver_id')
    group_id = data.get('group_id')
    content = data.get('content')
    if not token or (not receiver_id and not group_id) or not content:
        return
    user_id = decode_token(token)
    if not user_id:
        return
    db = get_db()
    if group_id:
        member = db.execute('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?', (group_id, user_id)).fetchone()
        if not member:
            return
    cursor = db.execute('''
        INSERT INTO messages (sender_id, receiver_id, group_id, content) 
        VALUES (?, ?, ?, ?)
    ''', (user_id, receiver_id, group_id, content))
    db.commit()
    message_id = cursor.lastrowid
    message = db.execute('SELECT * FROM messages WHERE id = ?', (message_id,)).fetchone()
    if group_id:
        socketio.emit('new_group_message', dict(message), room=f'group_{group_id}')
    else:
        socketio.emit('new_message', dict(message), room=f'user_{receiver_id}')
        socketio.emit('message_sent', dict(message), room=f'user_{user_id}')

if __name__ == '__main__':
    socketio.run(app, debug=True, host='0.0.0.0', port=5000)
