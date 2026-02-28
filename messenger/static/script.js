let socket;
let currentUser = null;
let token = localStorage.getItem('token');
let selectedUserId = null;
let selectedGroupId = null;
let messagesPage = 1;
let loadingMessages = false;
let hasMoreMessages = true;
let currentTab = 'chats';
let groups = [];

// Элементы DOM
const authDiv = document.getElementById('auth');
const chatDiv = document.getElementById('chat');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const authError = document.getElementById('auth-error');
const currentUserSpan = document.getElementById('current-user');
const chatsList = document.getElementById('chats-list');
const groupsList = document.getElementById('groups-list');
const messagesDiv = document.getElementById('messages');
const messageInput = document.querySelector('.message-input');
const chatHeader = document.getElementById('chat-header');
const messageText = document.getElementById('message-text');
const userAvatarImg = document.getElementById('user-avatar');

// Инициализация
window.onload = () => {
    if (token) {
        connectWebSocket();
    } else {
        showAuth();
    }
};

function showAuth() {
    authDiv.classList.remove('hidden');
    chatDiv.classList.add('hidden');
}

function showChat() {
    authDiv.classList.add('hidden');
    chatDiv.classList.remove('hidden');
}

// Аутентификация
async function register() {
    const username = usernameInput.value.trim();
    const password = passwordInput.value.trim();
    if (!username || !password) {
        authError.textContent = 'Заполните все поля';
        return;
    }
    try {
        const res = await fetch('/api/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (res.ok) {
            token = data.token;
            localStorage.setItem('token', token);
            currentUser = { id: data.user_id, username: data.username };
            connectWebSocket();
        } else {
            authError.textContent = data.error;
        }
    } catch (err) {
        authError.textContent = 'Ошибка соединения';
    }
}

async function login() {
    const username = usernameInput.value.trim();
    const password = passwordInput.value.trim();
    if (!username || !password) {
        authError.textContent = 'Заполните все поля';
        return;
    }
    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (res.ok) {
            token = data.token;
            localStorage.setItem('token', token);
            currentUser = { id: data.user_id, username: data.username };
            connectWebSocket();
        } else {
            authError.textContent = data.error;
        }
    } catch (err) {
        authError.textContent = 'Ошибка соединения';
    }
}

function logout() {
    localStorage.removeItem('token');
    if (socket) socket.disconnect();
    token = null;
    currentUser = null;
    showAuth();
}

// WebSocket
function connectWebSocket() {
    socket = io({ query: { token } });
    socket.on('connect', () => {
        console.log('WebSocket connected');
        showChat();
        currentUserSpan.textContent = currentUser.username;
        loadUsers();
        loadGroups();
        loadCurrentUserProfile();
    });
    socket.on('connected', (data) => {
        console.log('Connected as user', data.user_id);
    });
    socket.on('new_message', (message) => {
        if (selectedUserId && (message.sender_id === selectedUserId || message.receiver_id === selectedUserId)) {
            appendMessage(message, 'append');
        }
    });
    socket.on('new_group_message', (message) => {
        if (selectedGroupId === message.group_id) {
            appendMessage(message, 'append');
        }
    });
    socket.on('message_sent', (message) => {
        if (selectedUserId && message.receiver_id === selectedUserId) {
            appendMessage(message, 'append');
        }
    });
    socket.on('message_updated', (message) => {
        updateMessageInUI(message);
    });
    socket.on('message_deleted', (message) => {
        updateMessageInUI(message);
    });
    socket.on('group_deleted', (data) => {
        if (selectedGroupId === data.group_id) {
            selectedGroupId = null;
            chatHeader.textContent = 'Группа удалена';
            messagesDiv.innerHTML = '';
            messageInput.classList.add('hidden');
            loadGroups();
        }
    });
}

// Загрузка профиля текущего пользователя
async function loadCurrentUserProfile() {
    try {
        const res = await fetch(`/api/users/${currentUser.id}/profile`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const profile = await res.json();
        if (profile.avatar) {
            userAvatarImg.src = profile.avatar;
            userAvatarImg.classList.remove('hidden');
        }
    } catch (err) {
        console.error('Failed to load profile', err);
    }
}

// Загрузка пользователей
async function loadUsers() {
    try {
        const res = await fetch('/api/users', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const users = await res.json();
        renderUsers(users);
    } catch (err) {
        console.error('Failed to load users', err);
    }
}

function renderUsers(users) {
    chatsList.innerHTML = '';
    users.forEach(user => {
        const div = document.createElement('div');
        div.className = `user-item ${selectedUserId === user.id ? 'selected' : ''}`;
        const avatarHtml = user.avatar ? `<img src="${user.avatar}" class="user-item-avatar">` : '<div class="user-item-avatar"></div>';
        div.innerHTML = `${avatarHtml}<span>${user.username}</span>`;
        div.onclick = (e) => selectUser(user.id, user.username, e.currentTarget);
        chatsList.appendChild(div);
    });
}

// Загрузка групп
async function loadGroups() {
    try {
        const res = await fetch('/api/groups', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        groups = await res.json();
        renderGroups();
    } catch (err) {
        console.error('Failed to load groups', err);
    }
}

function renderGroups() {
    groupsList.innerHTML = '';
    groups.forEach(group => {
        const div = document.createElement('div');
        div.className = `user-item ${selectedGroupId === group.id ? 'selected' : ''}`;
        div.innerHTML = `<span># ${group.name}</span>`;
        div.onclick = (e) => selectGroup(group.id, group.name, e.currentTarget);
        groupsList.appendChild(div);
    });
}

// Создание группы
async function createGroup() {
    const name = document.getElementById('new-group-name').value.trim();
    if (!name) return;
    try {
        const res = await fetch('/api/groups', {
            method: 'POST',
            headers: { 
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ name })
        });
        const group = await res.json();
        if (res.ok) {
            document.getElementById('new-group-name').value = '';
            await loadGroups();
            selectGroup(group.id, group.name, null);
        } else {
            alert(group.error);
        }
    } catch (err) {
        console.error(err);
    }
}

// Переключение вкладок
function showTab(tab, tabElement) {
    currentTab = tab;
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tabElement.classList.add('active');
    document.getElementById('chats-list').classList.toggle('hidden', tab !== 'chats');
    document.getElementById('groups-list').classList.toggle('hidden', tab !== 'groups');
    document.querySelector('.create-group').classList.toggle('hidden', tab !== 'groups');
    if (tab === 'groups' && groups.length === 0) {
        loadGroups();
    }
    selectedUserId = null;
    selectedGroupId = null;
    chatHeader.textContent = 'Выберите чат или группу';
    messagesDiv.innerHTML = '';
    messageInput.classList.add('hidden');
}

// Выбор пользователя (личный чат)
function selectUser(userId, username, element) {
    selectedUserId = userId;
    selectedGroupId = null;
    chatHeader.textContent = `Чат с ${username}`;
    messageInput.classList.remove('hidden');
    messagesPage = 1;
    hasMoreMessages = true;
    messagesDiv.innerHTML = '';
    loadMessages();
    document.querySelectorAll('#chats-list .user-item').forEach(item => item.classList.remove('selected'));
    if (element) element.classList.add('selected');
    // Убираем кнопку удаления группы, если она была
    const deleteBtn = document.getElementById('delete-group-btn');
    if (deleteBtn) deleteBtn.remove();
}

// Загрузка личных сообщений
async function loadMessages() {
    if (loadingMessages || !hasMoreMessages || !selectedUserId) return;
    loadingMessages = true;
    try {
        const res = await fetch(`/api/messages/${selectedUserId}?page=${messagesPage}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const messages = await res.json();
        if (messages.length === 0) {
            hasMoreMessages = false;
        } else {
            messages.forEach(msg => appendMessage(msg, 'prepend'));
            messagesPage++;
        }
    } catch (err) {
        console.error('Failed to load messages', err);
    } finally {
        loadingMessages = false;
    }
}

// Выбор группы
function selectGroup(groupId, groupName, element) {
    selectedGroupId = groupId;
    selectedUserId = null;
    chatHeader.textContent = `Группа: ${groupName}`;
    messageInput.classList.remove('hidden');
    messagesPage = 1;
    hasMoreMessages = true;
    messagesDiv.innerHTML = '';
    loadGroupMessages();
    document.querySelectorAll('#groups-list .user-item').forEach(item => item.classList.remove('selected'));
    if (element) element.classList.add('selected');
    updateGroupHeader();
}

// Загрузка сообщений группы
async function loadGroupMessages() {
    if (loadingMessages || !hasMoreMessages || !selectedGroupId) return;
    loadingMessages = true;
    try {
        const res = await fetch(`/api/groups/${selectedGroupId}/messages?page=${messagesPage}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const messages = await res.json();
        if (messages.length === 0) {
            hasMoreMessages = false;
        } else {
            messages.forEach(msg => appendMessage(msg, 'prepend'));
            messagesPage++;
        }
    } catch (err) {
        console.error('Failed to load group messages', err);
    } finally {
        loadingMessages = false;
    }
}

// Отправка сообщения (текст или файл)
async function sendMessage() {
    const content = messageText.value.trim();
    const fileInput = document.getElementById('file-input');
    const file = fileInput.files[0];

    if (!content && !file) return;

    if (file) {
        const formData = new FormData();
        formData.append('file', file);
        if (selectedUserId) {
            formData.append('receiver_id', selectedUserId);
        } else if (selectedGroupId) {
            formData.append('group_id', selectedGroupId);
        } else {
            return;
        }
        try {
            const res = await fetch('/api/messages', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` },
                body: formData
            });
            const message = await res.json();
            if (res.ok) {
                appendMessage(message, 'append');
            } else {
                alert('Ошибка отправки файла');
            }
        } catch (err) {
            console.error(err);
        }
        fileInput.value = '';
    } else if (content) {
        socket.emit('send_message', {
            token,
            receiver_id: selectedUserId,
            group_id: selectedGroupId,
            content
        });
        messageText.value = '';
    }
}

// Отображение сообщения
function appendMessage(message, position = 'append') {
    const msgDiv = document.createElement('div');
    msgDiv.className = `message ${message.sender_id === currentUser.id ? 'sent' : 'received'}`;
    msgDiv.dataset.messageId = message.id;
    let contentHtml = '';
    if (message.content.startsWith('/uploads/') && !message.content.includes('Сообщение удалено')) {
        const filename = message.content.split('/').pop();
        contentHtml = `<a href="${message.content}" target="_blank" class="file-link">📎 ${filename}</a>`;
    } else {
        contentHtml = `<div>${message.content}</div>`;
    }
    if (message.edited) {
        contentHtml += ' <span class="edited-label">(ред.)</span>';
    }
    const time = new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    
    let actionsHtml = '';
    if (message.sender_id === currentUser.id && !message.deleted) {
        actionsHtml = `
            <div class="message-actions">
                <button class="edit-btn" onclick="editMessage(${message.id})">✎</button>
                <button class="delete-btn" onclick="deleteMessage(${message.id})">✖</button>
            </div>
        `;
    }
    
    msgDiv.innerHTML = `
        ${contentHtml}
        <div class="message-time">${time}</div>
        ${actionsHtml}
    `;
    
    if (position === 'append') {
        messagesDiv.appendChild(msgDiv);
        messagesDiv.scrollTop = messagesDiv.scrollHeight;
    } else {
        messagesDiv.prepend(msgDiv);
    }
}

// Обновление сообщения в UI
function updateMessageInUI(message) {
    const existingMsg = document.querySelector(`.message[data-message-id="${message.id}"]`);
    if (existingMsg) {
        let contentHtml = '';
        if (message.content.startsWith('/uploads/') && !message.content.includes('Сообщение удалено')) {
            const filename = message.content.split('/').pop();
            contentHtml = `<a href="${message.content}" target="_blank" class="file-link">📎 ${filename}</a>`;
        } else {
            contentHtml = `<div>${message.content}</div>`;
        }
        if (message.edited) {
            contentHtml += ' <span class="edited-label">(ред.)</span>';
        }
        existingMsg.innerHTML = `
            ${contentHtml}
            <div class="message-time">${new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
            ${message.sender_id === currentUser.id && !message.deleted ? `
                <div class="message-actions">
                    <button class="edit-btn" onclick="editMessage(${message.id})">✎</button>
                    <button class="delete-btn" onclick="deleteMessage(${message.id})">✖</button>
                </div>
            ` : ''}
        `;
    }
}

// Редактирование сообщения
async function editMessage(messageId) {
    const newContent = prompt('Введите новый текст сообщения:');
    if (!newContent || newContent.trim() === '') return;
    try {
        const res = await fetch(`/api/messages/${messageId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ content: newContent.trim() })
        });
        if (!res.ok) {
            const error = await res.json();
            alert(error.error || 'Ошибка редактирования');
        }
    } catch (err) {
        console.error(err);
        alert('Ошибка сети');
    }
}

// Удаление сообщения
async function deleteMessage(messageId) {
    if (!confirm('Удалить сообщение?')) return;
    try {
        const res = await fetch(`/api/messages/${messageId}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) {
            const error = await res.json();
            alert(error.error || 'Ошибка удаления');
        }
    } catch (err) {
        console.error(err);
        alert('Ошибка сети');
    }
}

// Удаление группы
async function deleteGroup() {
    if (!selectedGroupId) return;
    const group = groups.find(g => g.id === selectedGroupId);
    if (!group || group.created_by !== currentUser.id) {
        alert('Вы не можете удалить эту группу');
        return;
    }
    if (!confirm('Удалить группу? Все сообщения будут безвозвратно удалены.')) return;
    try {
        const res = await fetch(`/api/groups/${selectedGroupId}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) {
            const error = await res.json();
            alert(error.error || 'Ошибка удаления группы');
        }
    } catch (err) {
        console.error(err);
        alert('Ошибка сети');
    }
}

// Обновление шапки группы (кнопка удаления)
function updateGroupHeader() {
    const deleteBtn = document.getElementById('delete-group-btn');
    if (deleteBtn) deleteBtn.remove();
    if (!selectedGroupId) return;
    const group = groups.find(g => g.id === selectedGroupId);
    if (group && group.created_by === currentUser.id) {
        const btn = document.createElement('button');
        btn.id = 'delete-group-btn';
        btn.textContent = 'Удалить группу';
        btn.onclick = deleteGroup;
        chatHeader.appendChild(btn);
    }
}

// Загрузка аватара
function uploadAvatar() {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.onchange = async () => {
        const file = fileInput.files[0];
        if (!file) return;
        const formData = new FormData();
        formData.append('avatar', file);
        try {
            const res = await fetch('/api/users/profile/avatar', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` },
                body: formData
            });
            const data = await res.json();
            if (res.ok) {
                userAvatarImg.src = data.avatar;
                userAvatarImg.classList.remove('hidden');
                alert('Аватар обновлён');
            } else {
                alert(data.error || 'Ошибка загрузки');
            }
        } catch (err) {
            console.error(err);
        }
    };
    fileInput.click();
}

// Просмотр профиля (пока через alert)
function viewProfile(userId) {
    fetch(`/api/users/${userId}/profile`, {
        headers: { 'Authorization': `Bearer ${token}` }
    })
    .then(res => res.json())
    .then(profile => {
        alert(`Имя: ${profile.username}\nДата регистрации: ${new Date(profile.created_at).toLocaleDateString()}\nО себе: ${profile.bio || 'не указано'}`);
    })
    .catch(console.error);
}

// Бесконечная прокрутка
messagesDiv.addEventListener('scroll', () => {
    if (messagesDiv.scrollTop === 0) {
        if (selectedUserId) loadMessages();
        else if (selectedGroupId) loadGroupMessages();
    }
});
