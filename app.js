// 班级论坛前端：纯静态，只调 Worker 接口
const API = (window.FORUM_API || '').replace(/\/$/, '');
let token = localStorage.getItem('forum_token') || '';
let me = null;
let unread = 0;
let isAdmin = false;
let state = { tab: 'home', detail: null, profileTab: 'posts', searchQuery: '', searchTab: 'posts' };

const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 用于 inline onclick 里的 JS 字符串参数（先转 JS 转义，再转 HTML 实体）
const js = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function fmtTime(s) {
  if (!s) return '';
  const d = new Date(s), diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN');
}

function colorOf(name) {
  const colors = ['#2563eb', '#0891b2', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#4f46e5'];
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}

function avatar(user, size = 40) {
  const name = user?.nickname || '?';
  if (user?.avatar) return `<img class="avatar" style="width:${size}px;height:${size}px" src="${esc(user.avatar)}" alt="">`;
  return `<span class="avatar" style="width:${size}px;height:${size}px;background:${colorOf(name)}">${esc(name.slice(0, 1))}</span>`;
}

function excerpt(text, n = 90) {
  const t = String(text || '').replace(/^\[[^\]]*\]\s*/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '……' : t;
}

function renderBody(text) {
  let t = esc(text).replace(/^\[[^\]]*\]\s*/, '');
  t = t.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');
  return t.replace(/\n/g, '<br>');
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body && !(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { ...opts, headers });
  let data = {};
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/login') logoutLocal();
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function logoutLocal() {
  token = ''; me = null; unread = 0; isAdmin = false;
  localStorage.removeItem('forum_token');
}

function renderHeader() {
  $('#userArea').innerHTML = me
    ? `${avatar(me, 32)}<span>${esc(me.nickname)}</span>`
    : `<button class="btn-ghost" onclick="showAuth()">登录 / 注册</button>`;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  const badge = $('#badge');
  badge.textContent = unread > 99 ? '99+' : unread;
  badge.hidden = unread === 0;
}

function go(tab) {
  state.tab = tab; state.detail = null;
  render();
}

function needLogin() {
  $('#main').innerHTML = `<div class="empty">这个功能需要先登录<br><br><button class="btn primary" onclick="showAuth()">登录 / 注册</button></div>`;
}

let pendingLike = null; // 未登录时的点赞意图，登录后自动完成
function requireLogin() {
  if (!me) { showAuth(); return false; }
  return true;
}

async function render() {
  renderHeader();
  const main = $('#main');
  main.innerHTML = '<div class="loading">加载中…</div>';
  try {
    if (state.detail) return renderDetail(state.detail);
    if (state.tab === 'home') return renderHome();
    if (state.tab === 'search') return renderSearch();
    if (state.tab === 'post') return renderCompose();
    if (state.tab === 'messages') return renderMessages();
    if (state.tab === 'profile') return renderProfile();
  } catch (e) {
    main.innerHTML = `<div class="empty">${esc(e.message)}<br><br><button class="btn" onclick="render()">重试</button></div>`;
  }
}

// ---------- 首页 ----------
async function renderHome() {
  const { posts } = await api('/api/posts');
  $('#main').innerHTML = `
    <div class="page-head"><h1>最新帖子</h1><button class="btn primary" onclick="go('post')">发新帖</button></div>
    ${posts.length ? posts.map((p) => `
      <article class="card post-card" onclick="openPost(${p.number})">
        <div class="post-meta">
          ${avatar(p.author, 38)}
          <div><b>${esc(p.author?.nickname || p.githubAuthor)}</b><span>${fmtTime(p.createdAt)} · ${p.commentCount} 条评论</span></div>
        </div>
        <h2 class="post-title">${p.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(p.title)}</h2>
        <p class="post-excerpt">${esc(excerpt(p.body))}</p>
        <div class="post-foot"><span class="${p.liked ? 'liked' : ''}">${p.liked ? '♥' : '♡'} ${p.likeCount}</span><span>💬 ${p.commentCount}</span></div>
      </article>`).join('') : '<div class="empty">还没有帖子，来发第一帖吧</div>'}`;
}

// ---------- 帖子详情 ----------
async function openPost(number) {
  state.detail = number;
  render();
}
function buildCommentTree(comments) {
  const map = new Map();
  const roots = [];
  comments.forEach((c) => { c._children = []; map.set(c.nodeId, c); });
  comments.forEach((c) => {
    if (c.replyTo && map.has(c.replyTo)) map.get(c.replyTo)._children.push(c);
    else roots.push(c);
  });
  return roots;
}

function renderCommentNode(c, number, admin) {
  const who = c.author?.nickname || c.githubAuthor || '匿名';
  return `
    <div class="comment-card">
      <div class="post-meta">
        ${avatar(c.author, 34)}
        <div><b>${c.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(who)}</b><span>${fmtTime(c.createdAt)}${c.replyTo ? ' · 回复' : ''}</span></div>
        <button class="btn-like ${c.liked ? 'on' : ''}" data-like-type="comment" data-like-id="${js(c.nodeId)}" style="margin-left:auto" onclick="doLike('comment', '${js(c.nodeId)}', this)">${c.liked ? '♥' : '♡'} ${c.likeCount}</button>
        <button class="btn-ghost" onclick="showReply('${number}', '${js(c.nodeId)}', '${js(who)}')">回复</button>
        ${admin ? `<button class="btn-ghost" onclick="doPin('comment', '${js(c.nodeId)}', ${!!c.pinned})">${c.pinned ? '取消置顶' : '置顶'}</button>` : ''}
        ${admin || (me && c.author && me.id === c.author.id) ? `<button class="btn-ghost danger" onclick="doRemove('comment', '${js(c.nodeId)}')">删除</button>` : ''}
      </div>
      <div class="comment-body">${renderBody(c.body)}</div>
      <div class="reply-slot" id="reply-${c.nodeId}"></div>
      ${c._children.length ? `<div class="comment-children">${c._children.map((child) => renderCommentNode(child, number, admin)).join('')}</div>` : ''}
    </div>`;
}

async function renderDetail(number) {
  const { post, comments, following, isAdmin: admin } = await api(`/api/posts/${number}`);
  const roots = buildCommentTree(comments);
  $('#main').innerHTML = `
    <button class="back" onclick="go('home')">← 返回首页</button>
    <article class="card">
      <div class="post-meta">
        ${avatar(post.author, 46)}
        <div><b>${post.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(post.author?.nickname || post.githubAuthor)}</b><span>${fmtTime(post.createdAt)}</span></div>
        ${post.author && me && me.id === post.author.id ? `<span class="self-tag" style="margin-left:auto">这是你发的帖</span>` : post.author ? `<button class="btn" style="margin-left:auto" onclick="doFollow('${js(post.author.id)}', this)">${following ? '已关注' : '+ 关注'}</button>` : ''}
        ${admin ? `<button class="btn-ghost" onclick="doPin('discussion', '${post.number}', ${!!post.pinned})">${post.pinned ? '取消置顶' : '置顶'}</button>` : ''}
        ${admin || (me && post.author && me.id === post.author.id) ? `<button class="btn-ghost danger" onclick="doRemove('discussion', '${post.number}')">删除</button>` : ''}
      </div>
      <h1 class="detail-title">${esc(post.title)}</h1>
      <div class="detail-body">${renderBody(post.body)}</div>
      <div class="actions">
        <button class="btn-like ${post.liked ? 'on' : ''}" data-like-type="discussion" data-like-id="${post.number}" onclick="doLike('discussion', '${post.number}', this)">${post.liked ? '♥' : '♡'} ${post.likeCount}</button>
        <a class="btn" href="${esc(post.htmlUrl)}" target="_blank" rel="noopener">在 GitHub 查看</a>
      </div>
    </article>
    <h3 style="font-size:16px;margin:22px 0 10px">评论 (${comments.length})</h3>
    ${roots.length ? roots.map((c) => renderCommentNode(c, number, admin)).join('') : '<div class="empty">还没有评论</div>'}
    <div class="card comment-box">
      <textarea id="commentInput" placeholder="${me ? '说点什么…' : '登录后才能评论'}"></textarea>
      <button class="btn primary" onclick="doComment(${number})">发表评论</button>
    </div>`;
}

function showReply(number, nodeId, nickname) {
  if (!requireLogin()) return;
  document.querySelectorAll('.reply-slot').forEach((s) => { s.innerHTML = ''; });
  const slot = document.getElementById('reply-' + nodeId);
  if (!slot) return;
  slot.innerHTML = `
    <div class="reply-box">
      <textarea id="replyInput" placeholder="回复 @${nickname}…"></textarea>
      <button class="btn primary" onclick="doReply('${number}', '${js(nodeId)}')">发送回复</button>
      <button class="btn" onclick="this.closest('.reply-slot').innerHTML=''">取消</button>
    </div>`;
  slot.querySelector('textarea').focus();
}

async function doReply(number, replyTo) {
  const input = $('#replyInput');
  const body = input.value.trim();
  if (!body) return alert('回复内容不能为空');
  try {
    await api('/api/comments', { method: 'POST', body: JSON.stringify({ number, body, replyTo }) });
    renderDetail(number);
  } catch (e) { alert(e.message); }
}

async function doRemove(type, id) {
  if (!confirm('确定删除吗？此操作不可恢复。')) return;
  try {
    await api('/api/remove', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id }) });
    if (type === 'discussion') go('home');
    else renderDetail(state.detail);
  } catch (e) { alert(e.message); }
}

async function doComment(number) {
  if (!requireLogin()) return;
  const input = $('#commentInput');
  const body = input.value.trim();
  if (!body) return alert('评论内容不能为空');
  try {
    await api('/api/comments', { method: 'POST', body: JSON.stringify({ number, body }) });
    input.value = '';
    renderDetail(number);
  } catch (e) { alert(e.message); }
}

async function doLike(type, id, btn) {
  if (!me) { pendingLike = { type, id }; showAuth(); return; }
  try {
    const r = await api('/api/like', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id }) });
    btn.classList.toggle('on', r.liked);
    btn.textContent = `${r.liked ? '♥' : '♡'} ${r.count}`;
  } catch (e) { alert(e.message); }
}

async function doPin(type, id, pinned) {
  if (!requireLogin()) return;
  try {
    await api('/api/pin', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id, pinned: !pinned }) });
    if (type === 'discussion') renderDetail(state.detail);
    else renderDetail(state.detail);
  } catch (e) { alert(e.message); }
}

async function doFollow(userId, btn) {
  if (!requireLogin()) return;
  try {
    const r = await api('/api/follow', { method: 'POST', body: JSON.stringify({ userId }) });
    btn.textContent = r.following ? '已关注' : '+ 关注';
  } catch (e) { alert(e.message); }
}

// ---------- 搜索 ----------
async function renderSearch() {
  const q = state.searchQuery;
  $('#main').innerHTML = `
    <div class="page-head"><h1>搜索</h1></div>
    <div class="card">
      <div class="search-row">
        <input type="text" id="searchInput" placeholder="搜索帖子标题/正文，或账号 ID/昵称" value="${esc(q)}" onkeydown="if(event.key==='Enter')doSearch()">
        <button class="btn primary" onclick="doSearch()">搜索</button>
      </div>
    </div>
    ${q ? `<div class="tabs">
      <button class="${state.searchTab === 'posts' ? 'active' : ''}" onclick="switchSearch('posts')">帖子</button>
      <button class="${state.searchTab === 'users' ? 'active' : ''}" onclick="switchSearch('users')">账号</button>
    </div><div id="searchResults"><div class="loading">搜索中…</div></div>` : '<div class="empty">输入关键词开始搜索</div>'}`;
  if (q) loadSearchResults();
}

function doSearch() {
  state.searchQuery = $('#searchInput').value.trim();
  renderSearch();
}

function switchSearch(tab) {
  state.searchTab = tab;
  renderSearch();
}

async function loadSearchResults() {
  const box = $('#searchResults');
  if (!box) return;
  try {
    const { posts, users } = await api('/api/search?q=' + encodeURIComponent(state.searchQuery));
    if (state.searchTab === 'posts') {
      box.innerHTML = posts.length ? posts.map((p) => `
        <article class="card post-card" onclick="openPost(${p.number})">
          <div class="post-meta">
            ${avatar(p.author, 36)}
            <div><b>${esc(p.author?.nickname || p.githubAuthor)}</b><span>${fmtTime(p.createdAt)} · ${p.commentCount} 条评论</span></div>
          </div>
          <h2 class="post-title">${p.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(p.title)}</h2>
          <p class="post-excerpt">${esc(excerpt(p.body))}</p>
          <div class="post-foot"><span class="${p.liked ? 'liked' : ''}">${p.liked ? '♥' : '♡'} ${p.likeCount}</span></div>
        </article>`).join('') : '<div class="empty">没有找到相关帖子</div>';
    } else {
      box.innerHTML = users.length ? users.map((u) => `
        <div class="card post-meta">
          ${avatar(u, 40)}
          <div><b>${esc(u.nickname)}</b><span>@${esc(u.id)}</span></div>
          ${me && me.id !== u.id ? `<button class="btn" style="margin-left:auto" onclick="doFollow('${js(u.id)}', this)">+ 关注</button>` : ''}
        </div>`).join('') : '<div class="empty">没有找到相关账号</div>';
    }
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

// ---------- 发帖 ----------
function renderCompose() {
  $('#main').innerHTML = `
    <div class="page-head"><h1>发新帖</h1></div>
    <div class="card compose">
      <input id="titleInput" class="title-input" type="text" maxlength="200" placeholder="标题（会用大字号显示）">
      <textarea id="bodyInput" class="body-input" placeholder="正文…（内容太长在列表里会显示省略号）"></textarea>
      <div class="compose-tools">
        <label class="file-btn">上传图片<input type="file" id="imgInput" accept="image/*" hidden onchange="uploadImage(this)"></label>
        <span id="uploadStatus" class="hint">不审核，直接发布；图片会插入到正文末尾</span>
      </div>
      <button class="btn primary" onclick="submitPost()">发布</button>
    </div>`;
}

async function uploadImage(input) {
  if (!requireLogin()) { input.value = ''; return; }
  const file = input.files[0];
  if (!file) return;
  const status = $('#uploadStatus');
  status.textContent = '上传中…';
  try {
    const form = new FormData();
    form.append('file', file);
    const r = await api('/api/upload', { method: 'POST', body: form });
    const body = $('#bodyInput');
    body.value += (body.value ? '\n\n' : '') + `![${esc(file.name)}](${r.url})`;
    status.textContent = '图片已插入正文';
  } catch (e) { status.textContent = '上传失败：' + e.message; }
  input.value = '';
}

async function submitPost() {
  if (!requireLogin()) return;
  const title = $('#titleInput').value.trim();
  const body = $('#bodyInput').value.trim();
  if (!title || !body) return alert('标题和正文都要填');
  try {
    const r = await api('/api/posts', { method: 'POST', body: JSON.stringify({ title, body }) });
    openPost(r.number);
  } catch (e) { alert(e.message); }
}

// ---------- 消息 / 通知 ----------
async function renderMessages() {
  if (!me) return needLogin();
  const { notifications } = await api('/api/notifications');
  if (unread) {
    await api('/api/notifications/read', { method: 'POST', body: '{}' });
    unread = 0; renderHeader();
  }
  const text = (n) => {
    const who = esc(n.actor?.nickname || '某人');
    if (n.type === 'like') return `${who} 赞了你的${n.target_type === 'comment' ? '评论' : '帖子'}`;
    if (n.type === 'comment') return `${who} 评论了你的帖子`;
    if (n.type === 'reply') return `${who} 回复了你的评论`;
    if (n.type === 'follow') return `${who} 关注了你`;
    return `${who} 有新动态`;
  };
  $('#main').innerHTML = `
    <div class="page-head"><h1>消息</h1></div>
    ${notifications.length ? notifications.map((n) => `
      <div class="card notif-item ${n.is_read ? '' : 'unread'}" ${n.target_type === 'discussion' ? `onclick="openPost('${esc(n.target_id)}')" style="cursor:pointer"` : ''}>
        ${avatar(n.actor, 40)}
        <div class="txt">${text(n)}<div class="time">${fmtTime(n.created_at)}</div></div>
      </div>`).join('') : '<div class="empty">还没有消息。有人赞你、评论你或关注你时会显示在这里。</div>'}`;
}

// ---------- 我的 ----------
async function renderProfile() {
  if (!me) return needLogin();
  const [postsRes, commentsRes, followingRes] = await Promise.all([
    api('/api/my/posts'), api('/api/my/comments'), api('/api/following'),
  ]);
  const posts = postsRes.posts, comments = commentsRes.comments, following = followingRes.users;
  let content = '';
  if (state.profileTab === 'posts') {
    content = posts.length ? posts.map((p) => `
      <div class="card post-card" onclick="openPost(${p.discussion_number})">
        <h2 class="post-title" style="font-size:18px">${esc(p.title)}</h2>
        <p class="post-excerpt">${esc(excerpt(p.body))}</p>
        <div class="post-foot"><span>${fmtTime(p.created_at)}</span></div>
      </div>`).join('') : '<div class="empty">你还没发过帖子</div>';
  } else if (state.profileTab === 'comments') {
    content = comments.length ? comments.map((c) => `
      <div class="card">
        <div class="post-foot">评论于帖子 #${c.discussion_number} · ${fmtTime(c.created_at)}</div>
        <div class="comment-body">${esc(excerpt(c.body, 200))}</div>
      </div>`).join('') : '<div class="empty">你还没评论过</div>';
  } else {
    content = following.length ? following.map((u) => `
      <div class="card post-meta" style="margin-bottom:10px">
        ${avatar(u, 40)}<div><b>${esc(u.nickname)}</b><span>@${esc(u.id)}</span></div>
        <button class="btn" style="margin-left:auto" onclick="doFollow('${js(u.id)}', this)">已关注</button>
      </div>`).join('') : '<div class="empty">你还没关注任何人</div>';
  }

  const regLabel = me.regNo ? `<span class="reg-no">NO.${me.regNo}</span>` : '';
  $('#main').innerHTML = `
    <div class="card">
      <div class="profile-head">
        ${avatar(me, 64)}
        <div>
          <h2>${regLabel}${esc(me.nickname)}</h2>
          <div class="profile-stats"><span>@${esc(me.id)}</span><span>${posts.length} 帖</span><span>${comments.length} 评论</span><span>${following.length} 关注</span></div>
        </div>
        <div class="profile-actions">
          <button class="btn" onclick="go('messages')">查看消息${unread ? ` (${unread})` : ''}</button>
          <button class="btn" onclick="showEditBio()">编辑资料</button>
          <button class="btn" onclick="logout()">退出登录</button>
        </div>
      </div>
      <div class="bio-line" onclick="showEditBio()">${me.bio ? esc(me.bio) : '<span class="muted">点这里写个人简介…</span>'}</div>
    </div>
    <div class="tabs">
      <button class="${state.profileTab === 'posts' ? 'active' : ''}" onclick="switchProfile('posts')">发过的帖</button>
      <button class="${state.profileTab === 'comments' ? 'active' : ''}" onclick="switchProfile('comments')">评过的论</button>
      <button class="${state.profileTab === 'following' ? 'active' : ''}" onclick="switchProfile('following')">关注的人</button>
    </div>
    ${content}`;
}

// ---------- 编辑资料：简介 + 修改密码 ----------
function showEditBio() {
  const cur = me.bio || '';
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()">
      <div class="modal">
        <h2>编辑资料</h2>
        <div class="field"><label>个人简介（最多 200 字）</label>
          <textarea id="bioInput" maxlength="200" placeholder="介绍一下自己…">${esc(cur)}</textarea>
          <div class="hint" style="text-align:right"><span id="bioCount">${cur.length}</span>/200</div>
        </div>
        <div id="editMsg" class="hint"></div>
        <button class="btn primary" onclick="saveBio()">保存简介</button>
        <hr style="border:0;border-top:1px solid var(--border);margin:18px 0">
        <div class="field"><label>修改密码（需填旧密码）</label>
          <input type="password" id="oldPwd" placeholder="旧密码">
          <input type="password" id="newPwd" placeholder="新密码（至少 4 位）" style="margin-top:8px">
        </div>
        <button class="btn" onclick="savePassword()">修改密码</button>
        <button class="btn" style="margin-top:8px" onclick="closeAuth()">关闭</button>
      </div>
    </div>`;
  const ta = $('#bioInput');
  ta.addEventListener('input', () => { $('#bioCount').textContent = ta.value.length; });
}

async function saveBio() {
  const msg = $('#editMsg');
  msg.style.color = 'var(--danger)';
  try {
    const r = await api('/api/bio', { method: 'POST', body: JSON.stringify({ bio: $('#bioInput').value }) });
    me.bio = r.bio;
    msg.style.color = 'var(--primary)';
    msg.textContent = '简介已保存';
    setTimeout(() => { closeAuth(); renderProfile(); }, 500);
  } catch (e) { msg.textContent = e.message; }
}

async function savePassword() {
  const msg = $('#editMsg');
  msg.style.color = 'var(--danger)';
  const oldPassword = $('#oldPwd').value, newPassword = $('#newPwd').value;
  if (!oldPassword || !newPassword) return (msg.textContent = '旧密码和新密码都要填');
  try {
    const r = await api('/api/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
    msg.style.color = 'var(--primary)';
    msg.textContent = r.message;
    $('#oldPwd').value = ''; $('#newPwd').value = '';
  } catch (e) { msg.textContent = e.message; }
}

function switchProfile(tab) {
  state.profileTab = tab;
  renderProfile();
}

function logout() {
  logoutLocal();
  go('home');
}

// ---------- 登录 / 注册 ----------
let authModeValue = 'login';
function showAuth() {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()">
      <div class="modal">
        <h2>登录 / 注册</h2>
        <div class="tabs">
          <button id="tabLogin" onclick="setAuthMode('login')">登录</button>
          <button id="tabReg" onclick="setAuthMode('reg')">注册</button>
        </div>
        <div id="authFields"></div>
        <div id="authMsg" class="hint"></div>
      </div>
    </div>`;
  setAuthMode('login');
}
function closeAuth() { $('#modalRoot').innerHTML = ''; }

function setAuthMode(mode) {
  authModeValue = mode;
  $('#tabLogin').className = mode === 'login' ? 'active' : '';
  $('#tabReg').className = mode === 'reg' ? 'active' : '';
  const extra = mode === 'reg' ? `
    <div class="field"><label>昵称（展示用）</label><input type="text" id="fNick" placeholder="同学们看到的名字"></div>` : '';
  $('#authFields').innerHTML = `
    <div class="field"><label>ID</label><input type="text" id="fId" placeholder="你的账号"></div>
    <div class="field"><label>密码</label><input type="password" id="fPwd" placeholder="至少 4 位"></div>
    ${extra}
    <button class="btn primary" onclick="submitAuth()">${mode === 'login' ? '登录' : '注册'}</button>`;
}

async function submitAuth() {
  const id = $('#fId').value.trim(), password = $('#fPwd').value;
  const msg = $('#authMsg');
  msg.style.color = 'var(--danger)';
  msg.textContent = '';
  if (!id || !password) return (msg.textContent = 'ID 和密码都要填');
  try {
    if (authModeValue === 'reg') {
      const nickname = $('#fNick').value.trim();
      if (!nickname) return (msg.textContent = '昵称也要填');
      await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({ id, password, nickname }),
      });
      msg.style.color = 'var(--primary)';
      msg.textContent = '注册成功，正在登录…';
      // 注册后自动登录，不再要求手动登录第二遍
    }
    // 登录（注册成功后走这里自动登录）
    const r = await api('/api/login', { method: 'POST', body: JSON.stringify({ id, password }) });
    token = r.token; me = r.user;
    localStorage.setItem('forum_token', token);
    // 直接用登录接口返回的 isAdmin/unread，不再额外调 /api/me
    unread = r.unread || 0; isAdmin = !!r.isAdmin;
    closeAuth();
    // 登录前若有点赞意图，登录后自动完成那次点赞
    await render();
    if (pendingLike) {
      const pl = pendingLike; pendingLike = null;
      const btn = document.querySelector(`.btn-like[data-like-type="${pl.type}"][data-like-id="${pl.id}"]`);
      if (btn) await doLike(pl.type, pl.id, btn);
    }
  } catch (e) { msg.textContent = e.message; }
}

// ---------- 启动 ----------
async function init() {
  if (token) {
    try {
      const info = await api('/api/me');
      me = info.user; unread = info.unread; isAdmin = info.isAdmin;
    } catch (e) { logoutLocal(); }
  }
  document.querySelectorAll('#nav button').forEach((b) => {
    b.onclick = () => go(b.dataset.tab);
  });
  await render();
}
init();
