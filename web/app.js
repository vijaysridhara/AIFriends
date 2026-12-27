const $ = id => document.getElementById(id);
const token = document.querySelector('meta[name=session]').content;
let state, friendId, chatId, messages = [], edit, busy = false, retry = '';
let loadVersion = 0;
let discussion, discussionChat, openDiscussionChat, discussionTimer, discussionRequest = 0;
const requestedImages = new Map();
let imagePoll = 0, imageChat, imageChoice, imageDisplayed, imageUrl;
let completedImages = [];
const imagePreview = $('image-preview');
const previewImage = $('preview-image');

imagePreview.addEventListener('close', () => {
  if (previewImage.hasAttribute('src')) URL.revokeObjectURL(previewImage.src);
  previewImage.removeAttribute('src');
});
const speedControl = $('text-speed');
const speedPreference = localStorage.getItem('ai-friends-text-speed');
if (Array.from(speedControl.options).some(option => option.value === speedPreference)) {
  speedControl.value = speedPreference;
}
speedControl.onchange = () => localStorage.setItem('ai-friends-text-speed', speedControl.value);

function revealReply(partial) {
  let visible = 0;
  let credit = 0;
  let last = performance.now();
  let frame;
  let finish;
  let closed = false;

  function draw(now) {
    const rate = Number(speedControl.value);
    credit += (now - last) * rate / 1000;
    last = now;
    const end = rate ? Math.min(partial.content.length, visible + Math.floor(credit)) : partial.content.length;
    if (end !== visible) {
      credit -= Math.min(credit, end - visible);
      visible = end;
      const output = $('feed').lastElementChild?.querySelector('div');
      if (output) rich(output, partial.content.slice(0, visible));
      $('feed').scrollTop = $('feed').scrollHeight;
    }
    if (visible === partial.content.length) {
      credit = 0;
      if (finish) finish();
      else frame = requestAnimationFrame(draw);
    } else frame = requestAnimationFrame(draw);
  }

  frame = requestAnimationFrame(draw);
  return {
    done() {
      if (visible === partial.content.length || document.hidden) return Promise.resolve();
      return new Promise(resolve => {
        finish = resolve;
        document.addEventListener('visibilitychange', finish, {once: true});
      });
    },
    stop() {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(frame);
      if (finish) document.removeEventListener('visibilitychange', finish);
    }
  };
}

function confirmRemoval(message) {
  const dialog = $('confirmation');
  $('confirmation-message').textContent = message;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.showModal();
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'remove'), {once: true});
  });
}

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function button(label, action, style) {
  const element = node('button', label, style);
  element.type = 'button';
  element.onclick = action;
  return element;
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {headers: {'X-Session': token}} : {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Session': token},
    body: JSON.stringify(data)
  });
  if (!response.ok) throw Error((await response.json()).error);
  return response.json();
}

const friend = () => state.friends.find(item => item.id === friendId);
const activeDirection = () => state.director_notes.find(note => note.chat_id === chatId && note.friend_id === friendId);
const activeGroup = () => state.chats.find(chat => chat.id === chatId && chat.is_group);
const memoryAccess = item => item.friend_id === friendId ||
  state.memory_grants.some(grant => grant.memory_id === item.id && grant.friend_id === friendId);
const sharedMemory = item => state.memory_grants.some(grant => grant.memory_id === item.id);
const members = id => state.participants.filter(item => item.chat_id === id).map(item => item.friend_id);

function avatar(item, large = false) {
  const element = item.avatar ? node('img') : node('span', item.name.slice(0, 1).toUpperCase());
  element.className = 'avatar' + (large ? ' large' : '');
  if (item.avatar) {
    element.src = item.avatar;
    element.alt = item.name + ' portrait';
  }
  return element;
}

function identity(item) {
  const row = node('div', '', 'identity');
  const text = node('div', item.name);
  text.append(node('small', item.role, 'sub'));
  row.append(avatar(item), text);
  return row;
}

function inline(container, text) {
  const pattern = /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    container.append(document.createTextNode(text.slice(offset, match.index)));
    const raw = match[0];
    const link = raw.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/i);
    const bold = raw.startsWith('**');
    if (link) {
      const anchor = node('a', link[1]);
      anchor.href = link[2];
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      container.append(anchor);
    } else container.append(node(bold ? 'strong' : raw.startsWith('`') ? 'code' : 'em', raw.slice(bold ? 2 : 1, bold ? -2 : -1)));
    offset = match.index + raw.length;
  }
  container.append(document.createTextNode(text.slice(offset)));
}

function rich(container, text) {
  container.replaceChildren();
  let code, list;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      if (code) code = null;
      else {
        code = node('code');
        const pre = node('pre');
        pre.append(code);
        container.append(pre);
      }
      list = null;
    } else if (code) {
      code.append(document.createTextNode(line + '\n'));
    } else if (/^[-*] /.test(line) || /^\d+\. /.test(line)) {
      const tag = /^\d/.test(line) ? 'ol' : 'ul';
      if (!list || list.localName !== tag) {
        list = node(tag);
        container.append(list);
      }
      const item = node('li');
      inline(item, line.replace(/^(?:[-*]|\d+\.) /, ''));
      list.append(item);
    } else {
      list = null;
      if (!line.trim()) continue;
      const heading = /^#{1,6} /.test(line);
      const part = node(heading ? 'h3' : 'p');
      inline(part, heading ? line.replace(/^#+ /, '') : line);
      container.append(part);
    }
  }
}

const expandedMemories = new Set();
const personalitySaves = new Map();
let personalityFriend;
let photoReading = false, photoSelection = 0, photoDraftImage;
const PHOTO_INTRO = 'Here is a picture for you to view.';

function render() {
  $('about').textContent = 'About · ' + state.version.number;
  const current = friend();
  renderDiscussionControls();
  for (const id of ['composer', 'details', 'edit-friend', 'quick-personality', 'place', 'director-note', 'new-chat', 'new-group']) {
    $(id).hidden = !current;
  }
  if (!current) {
    for (const id of ['friends', 'chats', 'groups', 'identity', 'notice']) $(id).replaceChildren();
    $('group-speaker-label').hidden = true;
    const welcome = node('div', '', 'welcome');
    welcome.append(node('h1', 'Create a friend'), button('Add friend', () => friendEditor(), 'primary'));
    $('feed').replaceChildren(welcome);
    return;
  }
  const group = activeGroup();
  syncPersonality(current);
  $('erase-friend-memory').textContent = 'Erase ' + current.name + '’s memory';
  const direction = activeDirection();
  const directionButton = $('director-note');
  directionButton.textContent = direction
    ? 'Director’s note · ' + (direction.once_only ? 'Next reply' : 'Until cleared')
    : 'Director’s note';
  directionButton.title = direction?.content ?? 'Guide mood, choices, or actions';
  directionButton.classList.toggle('active', Boolean(direction));
  $('identity').replaceChildren(group ? node('strong', group.title) : identity(current));
  const speaker = $('group-speaker');
  $('group-speaker-label').hidden = !group;
  $('attach-photo').hidden = Boolean(group);
  $('attach-photo').disabled = busy || photoReading || discussionLocked();
  $('attach-photo').textContent = photoReading ? 'Reading photo…' : hasPhotoDraft() ? 'Remove description' : 'Attach photo';
  $('send-message').textContent = hasPhotoDraft() ? 'Send photo description' : 'Send';
  $('search-web').hidden = !JSON.parse(current.capabilities || '[]').includes('web')
    || (state.settings.disabled_tools ?? []).includes('web');
  $('search-web').disabled = busy || discussionLocked();
  $('ask-everyone').hidden = !group;
  $('ask-everyone').disabled = busy;
  $('message').placeholder = group ? 'Write a message or @mention a friend…' : 'Write a message…';
  speaker.replaceChildren(...(group ? members(group.id).map(id => new Option(state.friends.find(item => item.id === id).name, id)) : []));
  if (group) speaker.value = friendId;
  speaker.disabled = busy;
  $('groups').replaceChildren(...state.chats.filter(chat => chat.is_group).map(chat =>
    button(chat.title, () => select(members(chat.id)[0], chat.id), chat.id === chatId ? 'active' : '')));
  const placeId = state.chats.find(chat => chat.id === chatId)?.place_id;
  const place = state.places.find(item => item.id === placeId);
  $('place').textContent = place ? 'Place · ' + place.name : 'Set place';
  refreshImages();
  $('friends').replaceChildren(...state.friends.map(item => {
    const row = button('', () => select(item.id), item.id === friendId ? 'active' : '');
    row.append(identity(item));
    return row;
  }));
  $('chats').replaceChildren(...state.chats.filter(chat => !chat.is_group && chat.friend_id === friendId).map(chat =>
    button(chat.title, () => select(friendId, chat.id), chat.id === chatId ? 'active' : '')));
  $('profile').replaceChildren(avatar(current, true), node('h2', current.name), node('p', current.role + (current.age ? ' · ' + current.age : '')));
  if (current.appearance) $('profile').append(node('p', current.appearance));
  $('profile').append(node('p', current.provider === 'ollama' ? 'Ollama · ' + current.model : 'OpenAI · ' + current.model));
  const memories = state.memories.filter(memoryAccess);
  const displayedMemories = group ? [] : memories;
  $('add-memory').hidden = Boolean(group);
  $('memories').replaceChildren(...displayedMemories.map(item => {
    const entry = node('details', '', 'memory memory-entry');
    entry.open = expandedMemories.has(item.id);
    entry.ontoggle = () => {
      if (!entry.isConnected) return;
      if (entry.open) expandedMemories.add(item.id);
      else expandedMemories.delete(item.id);
    };
    const summary = node('summary');
    summary.append(
      node('small', item.kind + (sharedMemory(item) ? ' · Shared' : '') + (item.pinned ? ' · Pinned' : '') + (item.local_only ? ' · Local only' : '')),
      node('span', item.content.replace(/\s+/g, ' '), 'memory-preview')
    );
    entry.append(summary, node('p', item.content), button('Edit memory', () => memoryEditor(item)));
    return entry;
  }));
  if (group) $('memories').append(node('p', 'This group uses its shared transcript.'));
  else if (!memories.length) $('memories').append(node('p', 'Save something for ' + current.name + ' to recall later.'));
  const feed = $('feed');
  feed.replaceChildren();
  if (!messages.length) {
    const welcome = node('div', '', 'welcome');
    welcome.append(node('span', '✦', 'mark'), node('h1', group ? group.title : 'Say hello to ' + current.name + '.'), node('p', 'Start with whatever’s on your mind.'));
    if (!group && state.chats.some(chat => !chat.is_group && chat.friend_id === current.id && chat.id !== chatId && chat.title !== 'New conversation')) {
      const count = state.memories.filter(memoryAccess).length;
      welcome.append(node('p', count
        ? count + ' saved ' + (count === 1 ? 'memory is' : 'memories are') + ' available for recall in this new chat.'
        : 'This friend has no saved memories yet. Use Remember on a message or approve a memory suggestion to carry it across chats.'));
    }
    const prompts = node('div', '', 'prompts');
    for (const prompt of ['Help me think something through', 'Tell me a short story', 'Let’s talk about today']) {
      prompts.append(button(prompt, () => { $('message').value = prompt; $('message').focus(); }));
    }
    welcome.append(prompts);
    feed.append(welcome);
  }
  for (const item of messages) {
    const user = item.role === 'user';
    const box = node('article', '', 'message ' + item.role);
    const author = state.friends.find(person => person.id === item.speaker_id);
    box.append(node('strong', user ? (item.shared_excerpt ? 'You · Shared excerpt' : 'You') : author?.name ?? item.speaker_label ?? current.name, 'author'));
    const content = node('div');
    if (user) { content.textContent = item.content; content.style.whiteSpace = 'pre-wrap'; }
    else rich(content, item.content);
    if (!item.is_photo || item.content !== PHOTO_INTRO) box.append(content);
    if (item.is_photo) {
      const label = current.name + ' received a photo';
      const card = button('', event => { if (event.detail === 0) showPhotoDescription(item); }, 'photo-history-card');
      const icon = node('span', '📷', 'photo-history-icon');
      icon.setAttribute('aria-hidden', 'true');
      card.setAttribute('aria-label', label + '. Open photo and description');
      card.title = 'Double-click to open the photo';
      card.ondblclick = () => showPhotoDescription(item);
      card.append(icon, node('span', label));
      box.append(card);
    }
    if (item.id) {
      const actions = node('div', '', 'message-actions');
      const storyteller = author ?? (!group && !item.speaker_label ? current : undefined);
      if (!user && storyteller?.storyteller) {
        actions.append(button('Save as story', () => storyEditor({source: item, author: storyteller.name})));
      }
      if (user && !group) actions.append(button('Remember', () => memoryEditor({content: item.content, source_id: item.id})));
      if (!group && state.friends.length > 1) actions.append(button('Ask another friend', () => consultationEditor(item)));
      if (!group && shareGroups().length) actions.append(button('Share to group', () => shareEditor(item, 'message')));
      if (group) actions.append(button('Remember for group members', () => groupMemoryEditor(item)));
      actions.append(button('Edit', () => editMessage(item)), button('Delete', () => deleteMessage(item)));
      box.append(actions);
    }
    if (item.memories?.length) {
      const references = node('details', '', 'sub');
      references.append(node('summary', item.memories.length + ' saved memories supplied'));
      for (const id of item.memories) {
        const memory = state.memories.find(record => record.id === id && memoryAccess(record));
        references.append(memory ? button(memory.kind + ' · View memory', () => memoryEditor(memory))
          : node('p', 'Memory no longer available'));
      }
      box.append(references);
    }
    feed.append(box);
  }
  feed.scrollTop = feed.scrollHeight;
}

async function select(id, conversation) {
  if (busy) return;
  const version = ++loadVersion;
  const selected = conversation ?? state.chats.find(chat => !chat.is_group && chat.friend_id === id)?.id;
  const history = selected ? await api('chats/' + selected) : [];
  if (version !== loadVersion) return;
  if (friendId !== id || chatId !== selected) {
    ++photoSelection;
    photoReading = false;
    setPhotoDraft('');
  }
  friendId = id;
  chatId = selected;
  messages = history;
  if (discussionChat !== selected) { discussionChat = selected; discussion = undefined; }
  refreshDiscussion();
  retry = messages.at(-1)?.role === 'user' ? messages.at(-1).content : '';
  $('notice').replaceChildren();
  if (retry) showRetry('This message has no saved reply.');
  render();
  refreshSuggestions();
}

function messagePath(item) {
  return 'chats/' + chatId + '/messages/' + item.id;
}

function editMessage(item) {
  if (busy) return;
  editor('Edit message', messagePath(item), {action: 'edit'}, [
    field('Message', 'content', item.content, 'textarea'),
    node('p', 'Future replies use the edited text. Existing replies and saved memories are kept.')
  ]);
}

async function deleteMessage(item) {
  if (busy || !await confirmRemoval('Delete this message? Existing replies and saved memories will be kept.')) return;
  try {
    await api(messagePath(item), {action: 'delete'});
    state = await api('state');
    await select(friendId, chatId);
  } catch (error) {
    $('notice').textContent = error.message;
  }
}

function showRetry(message) {
  $('notice').replaceChildren(document.createTextNode(message + ' '),
    button('Retry reply', () => send(retry, true, false, photoDraftText())));
}

function showSearchApproval(request) {
  const notice = $('notice');
  const query = node('span', 'Send this query to Brave Search? “' + request.query + '”');
  const approve = button('Search', () => decide(true));
  const decline = button('Skip', () => decide(false));
  async function decide(allowed) {
    approve.disabled = decline.disabled = true;
    try {
      await api('tools/approve-search', {id: request.id, allowed});
      if (query.isConnected) notice.textContent = allowed ? 'Searching the web…' : 'Continuing without web search…';
    } catch (error) {
      if (query.isConnected) {
        notice.append(node('span', error.message));
        approve.disabled = decline.disabled = false;
      }
    }
  }
  notice.replaceChildren(query, approve, decline);
}

function mentionedSpeaker(text, group) {
  if (!group) return friendId;
  const lower = text.toLowerCase();
  const names = state.friends.filter(person => members(group.id).includes(person.id))
    .sort((a, b) => b.name.length - a.name.length);
  for (const mark of lower.matchAll(/(^|[^\p{L}\p{N}_])@/gu)) {
    const tail = lower.slice(mark.index + mark[0].length);
    const selected = names.find(person => {
      const name = person.name.toLowerCase();
      return tail.startsWith(name) && !/^[\p{L}\p{N}_]/u.test(tail.slice(name.length));
    });
    if (selected) return selected.id;
  }
  return friendId;
}

async function send(text, isRetry = false, everyone = false, photoDescription = '') {
  const photo = photoDescription ? photoDraftImage : undefined;
  if (busy || discussionLocked() || !text) return;
  ++loadVersion;
  busy = true;
  const speakerId = mentionedSpeaker(text, activeGroup());
  const speakerName = id => state.friends.find(person => person.id === id)?.name ?? 'Friend';
  $('send-message').disabled = true;
  $('ask-everyone').disabled = true;
  $('notice').textContent = everyone ? 'Starting group round…' : 'Waiting for ' + speakerName(speakerId) + '…';
  let partial, reveal;
  const errors = [];
  function startSpeaker(id) {
    partial = {role: 'assistant', content: '', speaker_id: id};
    messages.push(partial);
    $('notice').textContent = 'Waiting for ' + speakerName(id) + '…';
    render();
    reveal = revealReply(partial);
  }
  async function finishSpeaker() {
    if (!reveal) return;
    await reveal.done();
    reveal.stop();
    reveal = undefined;
  }
  try {
    if (!chatId) chatId = (await api('chats', {friend_id: friendId})).id;
    if (!isRetry) messages.push({role: 'user', content: text, is_photo: Boolean(photoDescription), photo_description: photoDescription});
    if (everyone) render();
    else startSpeaker(speakerId);

    const response = await fetch('/api/chats/' + chatId + (everyone ? '/round' : '/send'), {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Session': token},
      body: JSON.stringify({content: text, retry: isRetry, speaker_id: speakerId, photo_description: photoDescription, photo})
    });
    if (!response.ok) throw Error((await response.json()).error);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '', finished = false;
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.speaker_id) startSpeaker(event.speaker_id);
          if (event.search_approval) showSearchApproval(event.search_approval);
          if (event.error) {
            if (!everyone) throw Error(event.error);
            errors.push(speakerName(partial.speaker_id) + ' · ' + event.error);
            reveal?.stop();
            reveal = undefined;
            messages = messages.filter(item => item !== partial);
            partial = undefined;
            render();
          }
          if (event.delta) partial.content += event.delta;
          if (event.done) {
            partial.memories = event.memories;
            if (everyone) {
              await finishSpeaker();
              partial = undefined;
            } else finished = true;
          }
          if (event.round_done) finished = true;
        }
      }
    } finally {
      await reader.cancel();
    }
    if (!finished) throw Error('The reply ended unexpectedly.');
    if (!everyone) {
      $('notice').textContent = 'Displaying reply…';
      await finishSpeaker();
    }
    retry = '';
    if (photoDescription) setPhotoDraft('');
    $('notice').textContent = errors.join(' ');
    state = await api('state');
    messages = await api('chats/' + chatId);
    render();
  } catch (error) {
    reveal?.stop();
    messages = messages.filter(item => item !== partial);
    try {
      if (chatId) messages = await api('chats/' + chatId);
      state = await api('state');
    } catch { /* Keep visible messages if the local service is offline. */ }
    retry = messages.at(-1)?.role === 'user' ? messages.at(-1).content : '';
    if (retry) showRetry(error.message);
    else $('notice').textContent = error.message;
    render();
  } finally {
    busy = false;
    $('send-message').disabled = discussionLocked();
    $('ask-everyone').disabled = false;
    $('search-web').disabled = false;
    $('attach-photo').disabled = photoReading;
    $('group-speaker').disabled = false;
  }
}

function field(title, name, value, options) {
  const label = node('label', title);
  let input;
  if (Array.isArray(options)) {
    input = node('select');
    for (const option of options) input.append(new Option(option, option));
  } else if (options === 'textarea') {
    input = node('textarea');
    input.rows = 3;
  } else {
    input = node('input');
    input.type = options ?? 'text';
  }
  input.name = name;
  if (options === 'checkbox') input.checked = Boolean(value);
  else input.value = value ?? '';
  label.append(input);
  return label;
}

function editor(title, path, data, fields) {
  edit = {path, data};
  $('editor').classList.toggle('wide-editor', ['friends', 'image-configs', 'tools/run', 'tools/catalog'].includes(path));
  $('fields').replaceChildren(node('h2', title), ...fields);
  $('form-error').textContent = '';
  const submit = $('editor-form').querySelector('[type=submit]');
  submit.hidden = false;
  submit.textContent = 'Save';
  $('editor').showModal();
}

function ollamaPicker(target) {
  const panel = node('div');
  const label = node('label', 'Installed Ollama models');
  const select = node('select');
  const status = node('p', '', 'sub');
  status.setAttribute('role', 'status');
  label.append(select);
  select.onchange = () => {
    if (select.value) target.value = select.value;
  };
  const refresh = button('Refresh model list', load);
  async function load() {
    refresh.disabled = true;
    select.disabled = true;
    status.textContent = 'Loading models…';
    try {
      const {models} = await api('ollama/models');
      select.replaceChildren(new Option('Choose an installed model', ''), ...models.map(name => new Option(name, name)));
      select.value = models.includes(target.value) ? target.value : '';
      select.disabled = !models.length;
      status.textContent = models.length ? '' : 'Ollama has no installed models.';
    } catch (error) {
      select.replaceChildren(new Option('Model list unavailable', ''));
      status.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  }
  panel.append(label, refresh, status);
  return {panel, load};
}

function friendEditor(item = {}) {
  const photo = node('div', '', 'photo-editor');
  const preview = avatar({name: item.name || '?', avatar: item.avatar}, true);
  const upload = field('Profile photograph', 'photo', '', 'file');
  const input = upload.querySelector('input');
  input.accept = 'image/jpeg,image/png,image/webp';
  photo.append(preview, upload, button('Remove', () => {
    edit.data.avatar = '';
    input.value = '';
    photo.firstChild.replaceWith(avatar({name: item.name || '?'}, true));
  }));
  const providerField = field('Provider', 'provider', item.provider || 'ollama', ['ollama', 'openai']);
  const provider = providerField.querySelector('select');
  const modelField = field('Model name', 'model', item.model || 'llama3.2');
  const picker = ollamaPicker(modelField.querySelector('input'));
  function syncProvider() {
    picker.panel.hidden = provider.value !== 'ollama';
    if (!picker.panel.hidden) picker.load();
  }
  provider.onchange = syncProvider;
  const capabilities = node('details', '', 'capability-settings');
  const enabled = new Set(item.id ? JSON.parse(item.capabilities || '[]') : state.settings.tool_defaults ?? []);
  const disabledTools = new Set(state.settings.disabled_tools ?? []);
  capabilities.append(node('summary', 'Capabilities · ' + enabled.size + ' enabled'));
  const checks = node('div', '', 'capability-checks');
  for (const [key, label] of Object.entries(state.capabilities)) {
    const option = field(label + (disabledTools.has(key) ? ' (off in library)' : ''), 'capability-' + key, enabled.has(key), 'checkbox');
    option.querySelector('input').disabled = disabledTools.has(key);
    checks.append(option);
  }
  const searchMode = node('label', 'Web search during Ollama chat');
  const searchSelect = node('select');
  searchSelect.name = 'web_search_mode';
  searchSelect.append(new Option('Off', 'off'), new Option('Ask first', 'ask'), new Option('Allow when useful', 'allow'));
  searchSelect.value = item.web_search_mode ?? 'off';
  searchMode.append(searchSelect, node('small', 'Enable Search web above and configure a Brave Search key.', 'sub'));
  capabilities.append(checks, searchMode);
  editor(item.id ? 'Edit friend' : 'New friend', 'friends', {id: item.id, avatar: item.avatar || ''}, [
    photo, field('Name', 'name', item.name), field('Role', 'role', item.role),
    field('Age', 'age', item.age), field('Physical appearance', 'appearance', item.appearance, 'textarea'),
    field('Personality and tone', 'personality', item.personality, 'textarea'),
    field('Friend’s note (across chats)', 'friend_note', item.friend_note, 'textarea'),
    field('Storyteller', 'storyteller', item.storyteller, 'checkbox'),
    providerField, modelField, picker.panel,
    field('Local Ollama vision model (optional)', 'vision_model', item.vision_model),
    imageConfigField(item.image_config_id),
    field('Allow image requests in chat (Ollama tool calling)', 'image_tool', item.image_tool, 'checkbox'),
    field('Context budget', 'budget', item.budget || 4096, 'number'),
    field('Summarize older turns in long chats', 'summarize_chat', item.summarize_chat ?? true, 'checkbox'),
    field('Suggest memories with local Ollama', 'suggest_memories', item.suggest_memories, 'checkbox'),
    field('Auto-save facts, events, and preferences locally', 'auto_memory', item.auto_memory, 'checkbox'),
    capabilities
  ]);
  syncProvider();
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    const currentEdit = edit;
    const save = $('editor-form').querySelector('[type=submit]');
    save.disabled = true;
    try {
      if (file.size > 15000000) throw Error('Choose an image under 15 MB.');
      const image = await createImageBitmap(file);
      const canvas = node('canvas');
      canvas.width = canvas.height = 192;
      const side = Math.min(image.width, image.height);
      canvas.getContext('2d').drawImage(image, (image.width-side)/2, (image.height-side)/2, side, side, 0, 0, 192, 192);
      image.close();
      if (edit === currentEdit) {
        edit.data.avatar = canvas.toDataURL('image/jpeg', 0.82);
        photo.firstChild.replaceWith(avatar({avatar: edit.data.avatar, name: item.name || 'Friend'}, true));
        $('form-error').textContent = '';
      }
    } catch (error) {
      if (edit === currentEdit) $('form-error').textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
}


function discussionLocked() {
  return chatId === discussionChat && discussion?.status === 'active';
}

function renderDiscussionControls() {
  const trigger = $('delegation-button');
  const locked = discussionLocked();
  trigger.hidden = !chatId || !friend() || Boolean(activeGroup())
    || (state.friends.length < 2 && !discussion);
  trigger.textContent = locked ? 'Discussion in progress' : discussion ? 'Friend discussion' : 'Assign a task';
  $('message').disabled = locked;
  $('send-message').disabled = busy || locked;
  $('photo-description').disabled = locked;
  $('attach-photo').disabled = busy || photoReading || locked;
  $('search-web').disabled = busy || locked;
}

function delegationEditor() {
  if (busy || discussionLocked()) return;
  const label = node('label', 'Friend to persuade');
  const choices = node('select');
  choices.name = 'recipient_id';
  for (const person of state.friends.filter(person => person.id !== friendId)) {
    choices.append(new Option(person.name + ' · ' + person.provider, person.id));
  }
  label.append(choices);
  const local = field('Keep this discussion on this device', 'local_only', true, 'checkbox');
  local.querySelector('input').disabled = messages.some(message => message.local_only);
  editor('Assign a task to ' + friend().name, 'chats/' + chatId + '/delegation', {action: 'start'}, [
    label, field('Task to discuss', 'task', '', 'textarea'),
    field('Optional context to share with both friends', 'excerpt', '', 'textarea'), local,
    node('p', 'Both friends will receive the task and any context you enter here. The outcome will be saved as a shared memory.')
  ]);
}

function openDiscussion() {
  if (!discussion) return delegationEditor();
  if (openDiscussionChat !== chatId) {
    openDiscussionChat = chatId;
    $('delegation-error').textContent = '';
    $('delegation-note').value = '';
    $('delegation-note-form').dataset.discussion = '';
    $('delegation-feed').replaceChildren();
    delete $('delegation-feed').dataset.transcript;
  }
  drawDiscussion();
  if (!$('delegation-dialog').open) $('delegation-dialog').showModal();
}

function drawDiscussion() {
  if (!discussion || openDiscussionChat !== discussionChat) return;
  const {id, task, status, initiator, recipient, initiator_name, recipient_name, turns, notes} = discussion;
  $('delegation-title').textContent = initiator_name + ' and ' + recipient_name;
  $('delegation-task').textContent = task;
  const next = turns.length % 2 ? recipient_name : initiator_name;
  $('delegation-status').textContent = ({
    active: 'Waiting for ' + next + '…', agreed: recipient_name + ' agreed.',
    declined: recipient_name + ' declined.', limit: 'Turn limit reached without a decision.',
    stopped: 'Discussion stopped.', failed: 'The model could not complete the discussion.'
  })[status] + (discussion.memory_id ? ' Shared memory saved.' : '');
  const feed = $('delegation-feed');
  const transcript = JSON.stringify([id, turns]);
  if (feed.dataset.transcript !== transcript) {
    const follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
    feed.replaceChildren(...turns.map(turn => {
      const item = node('article');
      item.append(node('strong', turn.speaker), node('p', turn.content));
      return item;
    }));
    feed.dataset.transcript = transcript;
    if (follow) feed.scrollTop = feed.scrollHeight;
  }
  const form = $('delegation-note-form');
  form.hidden = status !== 'active';
  $('delegation-stop').hidden = form.hidden;
  $('delegation-close').textContent = status === 'active' ? 'Hide' : 'Close';
  if (status !== 'active') {
    const footer = $('delegation-close').parentElement;
    if (!$('delegation-new')) {
      const start = button('Assign another task', () => {
        $('delegation-dialog').close();
        delegationEditor();
      });
      start.id = 'delegation-new';
      footer.prepend(start);
    }
  }
  if ($('delegation-new')) $('delegation-new').hidden = status === 'active';
  if (form.dataset.discussion !== String(id)) {
    form.dataset.discussion = id;
    $('delegation-speaker').replaceChildren(new Option(initiator_name, initiator), new Option(recipient_name, recipient));
    $('delegation-note').value = notes[initiator] ?? '';
  }
}

async function refreshDiscussion() {
  clearTimeout(discussionTimer);
  const origin = chatId;
  const request = ++discussionRequest;
  if (!origin || activeGroup()) return;
  try {
    const result = await api('chats/' + origin + '/delegation');
    if (request !== discussionRequest || chatId !== origin) return;
    const ended = discussionLocked() && result.discussion?.status !== 'active';
    discussion = result.discussion;
    renderDiscussionControls();
    drawDiscussion();
    if (ended) {
      state = await api('state');
      render();
    }
  } catch (error) {
    if (openDiscussionChat === origin) $('delegation-error').textContent = error.message;
  } finally {
    if (request === discussionRequest) discussionTimer = setTimeout(refreshDiscussion, 1300);
  }
}

async function changeDiscussion(data) {
  const origin = openDiscussionChat;
  $('delegation-error').textContent = '';
  try {
    await api('chats/' + origin + '/delegation', {id: discussion.id, ...data});
    await refreshDiscussion();
    if (data.action === 'note' && discussionLocked()) {
      $('delegation-error').textContent = data.content.trim() ? 'Note queued for the next available reply.' : 'Note cleared.';
    }
  } catch (error) {
    $('delegation-error').textContent = error.message;
  }
}

$('delegation-button').onclick = openDiscussion;
$('delegation-close').onclick = () => $('delegation-dialog').close();
$('delegation-dialog').addEventListener('close', () => { openDiscussionChat = undefined; });
$('delegation-stop').onclick = () => changeDiscussion({action: 'stop'});
$('delegation-speaker').onchange = event => {
  $('delegation-note').value = discussion?.notes[event.target.value] ?? '';
};
$('delegation-note-form').onsubmit = event => {
  event.preventDefault();
  changeDiscussion({action: 'note', friend_id: $('delegation-speaker').value, content: $('delegation-note').value});
};

function consultationEditor(message) {
  if (busy || discussionLocked()) return;
  const label = node('label', 'Friend to ask');
  const choices = node('select');
  choices.name = 'recipient_id';
  for (const person of state.friends.filter(person => person.id !== friendId)) {
    choices.append(new Option(person.name + ' · ' + person.provider, person.id));
  }
  label.append(choices);
  const local = field('Keep this exchange on this device', 'local_only', true, 'checkbox');
  local.querySelector('input').disabled = Boolean(message.local_only);
  editor('Ask a friend to speak to ' + friend().name, 'chats/' + chatId + '/consult', {source_id: message.id}, [
    label, field('What would you like them to say or do?', 'content', message.content.slice(0, 3000), 'textarea'),
    node('p', 'The other friend gets this request and addresses ' + friend().name + ' directly. You take the next turn.'),
    local, field('Save the exchange for both friends', 'remember', true, 'checkbox')
  ]);
}

function shareGroups() {
  return state.chats.filter(chat => chat.is_group && members(chat.id).includes(friendId));
}

function shareEditor(item, sourceType) {
  const groups = shareGroups();
  if (!groups.length) return;
  const label = node('label', 'Destination group');
  const destinations = node('select');
  destinations.name = 'destination_id';
  for (const group of groups) destinations.append(new Option(group.title, group.id));
  label.append(destinations);
  const local = field('Keep excerpt and resulting replies on this device', 'local_only', true, 'checkbox');
  local.querySelector('input').disabled = Boolean(item.local_only);
  editor('Share to group', 'share-excerpt', {friend_id: friendId, source_id: item.id, source_type: sourceType}, [
    label, field('Excerpt to share', 'content', item.content.slice(0, 3000), 'textarea'), local,
    node('p', 'The selected group will see the text above.')
  ]);
}

function groupMemoryEditor(message) {
  const group = activeGroup();
  if (!group) return;
  memoryEditor({content: message.content, source_id: message.id});
  edit.groupMembers = members(group.id);
  $('fields').firstElementChild.textContent = 'Remember for group members';
  $('fields').append(node('p', 'Choose who can recall this in future one-to-one chats. Everyone selected shares the same saved memory.'));
  for (const id of edit.groupMembers) {
    $('fields').append(field(state.friends.find(person => person.id === id).name, 'recipient-' + id, true, 'checkbox'));
  }
}

function memoryEditor(item = {}) {
  editor(item.id ? 'Edit memory' : 'Save a memory', 'memories',
    {id: item.id, suggestion_id: item.suggestion_id, source_id: item.source_id, friend_id: item.friend_id ?? friendId, friend_group_id: item.friend_group_id}, [
    ...(item.id && sharedMemory(item) ? [node('p', 'Changes apply to everyone who received this memory.')] : []),
    ...(item.id && item.source_id ? [node('p', 'Source message #' + item.source_id)] : []),
    field('Type', 'kind', item.kind || 'Fact', ['Fact', 'Event', 'Secret', 'Instruction', 'Preference']),
    field('What should your friend remember?', 'content', item.content, 'textarea'),
    field('Pin this memory', 'pinned', item.pinned, 'checkbox'),
    field('Keep saved memory on this device', 'local_only', item.local_only ?? true, 'checkbox'),
    node('p', 'This applies to the memory record. Original chat messages follow the chat’s provider settings.')
  ]);
  if (item.id && shareGroups().length) $('fields').append(button('Share to group', () => {
    $('editor').close();
    shareEditor(item, 'memory');
  }));
  if (item.id) $('fields').append(button('Forget memory', async () => {
    if (!await confirmRemoval(sharedMemory(item) ? 'Remove this saved memory for everyone who received it?' : 'Remove this saved memory?')) return;
    try {
      await api('memories', {...edit.data, delete: true});
      state = await api('state');
      $('editor').close();
      render();
    } catch (error) { $('form-error').textContent = error.message; }
  }));
}

$('editor-form').onsubmit = async event => {
  event.preventDefault();
  if (event.target.querySelector('[type=submit]').hidden) return;
  const currentEdit = edit;
  const data = {...currentEdit.data};
  for (const input of event.target.elements) {
    if (input.name && input.type !== 'file') data[input.name] = input.type === 'checkbox' ? input.checked : input.value;
  }
  if (currentEdit.groupMembers) {
    data.recipients = currentEdit.groupMembers.filter(id => data['recipient-' + id]);
    if (!data.recipients.length) {
      $('form-error').textContent = 'Select at least one group member.';
      return;
    }
  }
  if (currentEdit.path === 'friends') {
    data.capabilities = Object.keys(state.capabilities).filter(key => data['capability-' + key]);
  }
  if (currentEdit.path === 'groups' || currentEdit.path === 'friend-groups') {
    data.members = state.friends.filter(person => data['member-' + person.id]).map(person => person.id);
  }
  const save = event.submitter;
  save.disabled = true;
  try {
    let path = currentEdit.path;
    if (path === 'image-request') {
      if (!chatId) chatId = (await api('chats', {friend_id: data.friend_id})).id;
      path = 'chats/' + chatId + '/images';
    }
    if (path === 'director-note') {
      if (!chatId && !data.content.trim()) {
        $('editor').close();
        return;
      }
      if (!chatId) chatId = (await api('chats', {friend_id: data.friend_id})).id;
      path = 'chats/' + chatId + '/director-note';
    }
    if (path === 'conversation-place') {
      if (!chatId) chatId = (await api('chats', {friend_id: friendId})).id;
      path = 'chats/' + chatId + '/place';
    }
    if (path === 'share-excerpt') path = 'chats/' + data.destination_id + '/share';
    if (path.endsWith('/consult')) $('form-error').textContent = 'Waiting for the selected friend…';
    const result = await api(path, data);
    const imageRequest = path.match(/^chats\/(\d+)\/images$/);
    if (imageRequest && result.id) requestedImages.set(Number(imageRequest[1]), result.id);
    if (!path.endsWith('/delegation')) state = await api('state');
    if (edit !== currentEdit || !$('editor').open) {
      render();
      return;
    }
    $('editor').close();
    if (currentEdit.path === 'memories') refreshSuggestions();
    if (currentEdit.path.endsWith('/images')) refreshImages();
    if (currentEdit.path === 'stories' || currentEdit.path.startsWith('stories/')) {
      await openStory(result.id);
    } else if (currentEdit.path === 'friend-groups') {
      friendGroupEditor(state.friend_groups.find(item => item.id === result.id));
    } else if (currentEdit.path.endsWith('/delegation')) {
      const origin = Number(currentEdit.path.split('/')[1]);
      if (origin === chatId) {
        ++discussionRequest;
        discussionChat = origin;
        discussion = result.discussion;
        renderDiscussionControls();
        openDiscussion();
        refreshDiscussion();
        if (!discussionLocked()) {
          state = await api('state');
          render();
        }
      }
    } else if (currentEdit.path.endsWith('/consult')) await select(friendId, chatId);
    else if (currentEdit.path === 'share-excerpt') await select(data.friend_id, Number(data.destination_id));
    else if (currentEdit.path === 'groups') await select(members(result.id)[0], result.id);
    else if (data.action === 'edit') await select(friendId, chatId);
    else if (currentEdit.path === 'friends' && !data.id && !busy) await select(result.id);
    else render();
  } catch (error) { $('form-error').textContent = error.message; }
  finally { save.disabled = false; }
};

$('close').onclick = () => $('editor').close();
$('add-friend').onclick = () => friendEditor();
$('edit-friend').onclick = () => friendEditor(friend());
$('add-memory').onclick = () => memoryEditor();
$('settings').onclick = () => {
  const urlField = field('SwarmUI server URL', 'swarm_url', state.settings.swarm_url, 'url');
  const status = node('p', '', 'sub');
  status.setAttribute('role', 'status');
  const test = button('Test SwarmUI connection', async () => {
    test.disabled = true;
    status.textContent = 'Connecting to SwarmUI…';
    try {
      const catalog = await api('swarm/catalog', {url: urlField.querySelector('input').value});
      status.textContent = 'Connected to SwarmUI. ' + catalog.model.length + ' checkpoints available.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      test.disabled = false;
    }
  });
  editor('Connection settings', 'settings', {}, [
    urlField, test, status,
    button('Backup and restore', () => {
      $('editor').close();
      libraryBackupEditor();
    }),
    button('Image model configurations', () => {
      $('editor').close();
      imageConfigList();
    }),
    field('Ollama server URL', 'ollama_url', state.settings.ollama_url, 'url'),
    field('Local embedding model (optional)', 'embedding_model', state.settings.embedding_model),
    node('p', 'Enter an installed model such as embeddinggemma for semantic memory search. Leave blank for keyword search only.'),
    node('p', 'For OpenAI, set OPENAI_API_KEY before launching the app and choose OpenAI in the friend profile.')
  ]);
};
$('new-chat').onclick = async () => {
  if (busy) return;
  try {
    const chat = await api('chats', {friend_id: friendId});
    state = await api('state');
    await select(friendId, chat.id);
    $('message').focus();
  } catch (error) { $('notice').textContent = error.message; }
};
$('composer').onsubmit = event => {
  event.preventDefault();
  if (discussionLocked()) return;
  const description = photoDraftText();
  const text = $('message').value.trim() || (description ? PHOTO_INTRO : '');
  if (hasPhotoDraft() && !description) {
    $('notice').textContent = 'Enter a photo description or remove it before sending.';
    return;
  }
  if (!busy && text) {
    if (!description) $('message').value = '';
    send(text, false, event.submitter?.id === 'ask-everyone', description)
      .then(() => { if (description && !hasPhotoDraft() && $('message').value.trim() === text) $('message').value = ''; });
  }
};
$('message').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
};

try {
  state = await api('state');
  if (state.friends.length) await select(state.friends[0].id);
  else render();
} catch (error) {
  $('notice').textContent = error.message;
}

function placeEditor(item = {}) {
  editor(item.id ? 'Edit place' : 'New place', 'places', {id: item.id}, [
    field('Name', 'name', item.name),
    field('Description', 'description', item.description, 'textarea')
  ]);
}

$('director-note').onclick = () => {
  if (busy) return;
  const direction = activeDirection();
  const content = field('What should this friend feel, choose, or do?', 'content', direction?.content, 'textarea');
  content.querySelector('textarea').maxLength = 1500;
  const duration = node('label', 'Duration');
  const mode = node('select');
  mode.name = 'mode';
  mode.append(new Option('Next reply only', 'once'), new Option('Until cleared', 'persistent'));
  mode.value = direction && !direction.once_only ? 'persistent' : 'once';
  duration.append(mode);
  const fields = [content, duration, node('p', 'This instruction stays outside the dialogue and applies to ' + friend().name + ' in this conversation.')];
  if (direction) fields.push(button('Clear note', () => {
    content.querySelector('textarea').value = '';
    $('editor-form').requestSubmit($('editor-form').querySelector('[type=submit]'));
  }));
  editor('Director’s note for ' + friend().name, 'director-note', {friend_id: friendId}, fields);
};

$('place').onclick = () => {
  if (busy) return;
  const selected = state.chats.find(chat => chat.id === chatId)?.place_id;
  const label = node('label', 'Where are you talking?');
  const choices = node('select');
  choices.name = 'place_id';
  choices.append(new Option('No specified place', ''));
  for (const place of state.places) choices.append(new Option(place.name, place.id));
  choices.value = selected ?? '';
  label.append(choices);
  function openPlace(place) {
    $('editor').close();
    placeEditor(place);
  }
  editor('Conversation place', 'conversation-place', {}, [
    label, button('New place', () => openPlace()),
    button('Edit selected place', () => {
      const place = state.places.find(item => item.id === Number(choices.value));
      if (place) openPlace(place);
    })
  ]);
};

async function refreshSuggestions() {
  if (activeGroup()) {
    $('suggestions').replaceChildren();
    return;
  }
  const id = friendId;
  try {
    const {items, failed, saved, queued, empty, unchecked_legacy} = await api('friends/' + id + '/suggestions');
    if (id !== friendId || activeGroup()) return;
    if (!busy && !$('editor').open && saved !== undefined && saved !== state.memories.filter(item => item.friend_id === id).length) {
      const refreshed = await api('state');
      if (id !== friendId || activeGroup() || busy || $('editor').open) return;
      state = refreshed;
      render();
    }
    const panel = $('suggestions');
    panel.replaceChildren();
    if (friend().suggest_memories) panel.append(button('Scan earlier chats for memories', async () => {
      try {
        const result = await api('suggestions/scan', {friend_id: id});
        $('notice').textContent = result.saved + ' pending facts saved · ' + result.queued + ' earlier messages queued.';
        refreshSuggestions();
      } catch (error) { $('notice').textContent = error.message; }
    }));
    if (unchecked_legacy && friend().suggest_memories) panel.append(button('Recheck earlier messages', async () => {
      if (!await confirmRemoval('Recheck earlier messages with the updated extractor? This can bring back details you previously dismissed.')) return;
      try {
        const result = await api('suggestions/recheck', {friend_id: id});
        $('notice').textContent = result.queued + ' earlier messages queued for recheck.';
        refreshSuggestions();
      } catch (error) { $('notice').textContent = error.message; }
    }));
    if (empty && friend().suggest_memories) panel.append(node('p', empty + ' messages contained no memory candidates.', 'sub'));
    if (queued && friend().suggest_memories) panel.append(node('p', queued + ' messages awaiting extraction.', 'sub'));
    if (items.length || failed) panel.append(node('h2', 'Memory suggestions'));
    for (const item of items) {
      const card = node('div', '', 'memory');
      card.append(node('small', item.kind), node('p', item.content),
        button('Review', () => {
          memoryEditor({suggestion_id: item.id, kind: item.kind, content: item.content});
          $('fields').append(node('p', 'From your message: ' + item.source));
        }),
        button('Dismiss', async () => {
          try {
            await api('memories', {suggestion_id: item.id, friend_id: id, dismiss: true});
            refreshSuggestions();
          } catch (error) { $('notice').textContent = error.message; }
        }));
      panel.append(card);
    }
    if (failed) panel.append(button('Retry ' + failed + ' failed extractions', async () => {
      try {
        await api('suggestions/retry', {friend_id: id});
        refreshSuggestions();
      } catch (error) { $('notice').textContent = error.message; }
    }));
  } catch { /* The next refresh will retry. */ }
}

setInterval(() => { if (friendId) refreshSuggestions(); }, 5000);

$('manage-friend').onclick = () => {
  if (busy) return;
  const {id, name} = friend();
  async function cleanup(scope, description) {
    if (!await confirmRemoval(description + ' This action is permanent.')) return;
    try {
      await api('friends/' + id + '/cleanup', {scope});
      state = await api('state');
      $('editor').close();
      if (scope === 'friend') {
        friendId = undefined;
        chatId = undefined;
        if (state.friends.length) await select(state.friends[0].id);
        else render();
      } else await select(id, scope === 'history' && !activeGroup() ? undefined : chatId);
    } catch (error) {
      $('form-error').textContent = error.message;
    }
  }
  editor('Manage ' + name, '', {}, [
    node('p', 'Clear chat history to remove every conversation and pending suggestion while retaining saved memories.'),
    button('Clear chat history', () => cleanup('history', 'Delete all conversations and pending suggestions for ' + name + '?')),
    node('p', 'Clear all memories to remove access to saved memories and discard pending suggestions. Other recipients keep shared memories. Past chat messages remain available.'),
    button('Clear all memories', () => cleanup('memories', 'Delete all saved memories and pending suggestions for ' + name + '?')),
    node('p', 'Delete this friend, their private chats, and their memory library. Shared records and group chats stay with remaining participants.'),
    button('Delete friend', () => cleanup('friend', 'Delete ' + name + ', their private conversations, and their memories? Groups without any remaining friends will also be deleted.'))
  ]);
  const save = $('editor-form').querySelector('[type=submit]');
  save.hidden = true;
  $('editor').addEventListener('close', () => { save.hidden = false; }, {once:true});
};

$('new-group').onclick = () => {
  if (busy) return;
  editor('New group chat', 'groups', {}, [
    field('Group name', 'title'),
    node('p', 'Choose at least two friends. Each selected speaker receives the shared transcript through its configured provider.'),
    ...state.friends.map(person => field(person.name, 'member-' + person.id, false, 'checkbox'))
  ]);
};

$('group-speaker').onchange = async event => {
  if (!busy && activeGroup()) await select(Number(event.target.value), chatId);
};

function imageConfigField(id) {
  const label = node('label', 'Image model configuration');
  const select = node('select');
  select.name = 'image_config_id';
  select.append(new Option('None', ''), ...state.image_configs.map(config => new Option(config.title, config.id)));
  select.value = id ?? '';
  label.append(select);
  return label;
}

function imageConfigList() {
  editor('Image model configurations', '', {}, [
    ...state.image_configs.map(config => button(config.title, () => {
      $('editor').close();
      imageConfigEditor(config);
    })),
    button('Add configuration', () => {
      $('editor').close();
      imageConfigEditor();
    })
  ]);
  const save = $('editor-form').querySelector('[type=submit]');
  save.hidden = true;
  function restore() { save.hidden = false; }
  $('editor').addEventListener('close', restore, {once:true});
}

function imageConfigEditor(config = {}, duplicate = false) {
  const fields = [
    field('Title', 'title', duplicate ? config.title + ' copy' : config.title),
    field('SwarmUI checkpoint name', 'model', config.model),
    field('Width', 'width', config.width ?? 1024, 'number'),
    field('Height', 'height', config.height ?? 1024, 'number'),
    field('Steps', 'steps', config.steps ?? 20, 'number'),
    field('CFG scale', 'cfgscale', config.cfgscale ?? 7, 'number'),
    field('Sampler', 'sampler', config.sampler),
    field('Scheduler', 'scheduler', config.scheduler),
    field('VAE', 'vae', config.vae),
    field('LoRAs, one per line (model | weight)', 'loras',
      (config.loras ?? []).map(([name, weight]) => name + ' | ' + weight).join('\n'), 'textarea'),
    field('Negative prompt', 'negativeprompt', config.negativeprompt, 'textarea'),
    field('Positive prompt prefix or score tags', 'prefix', config.prefix, 'textarea')
  ];
  fields[5].querySelector('input').step = 'any';
  if (config.id && !duplicate) {
    fields.push(button('Duplicate', () => {
      $('editor').close();
      imageConfigEditor(config, true);
    }));
    fields.push(button('Remove configuration', async () => {
      if (!await confirmRemoval('Remove this configuration and unassign it from friends? Existing jobs keep their saved settings.')) return;
      try {
        await api('image-configs', {id: config.id, delete: true});
        state = await api('state');
        $('editor').close();
        render();
      } catch (error) { $('form-error').textContent = error.message; }
    }));
  }
  const tools = node('div');
  const status = node('p', '', 'sub');
  status.setAttribute('role', 'status');
  const loraPicker = node('label', 'Available LoRAs');
  const loraSelect = node('select');
  loraPicker.append(loraSelect);
  loraPicker.hidden = true;
  const addLora = button('Add selected LoRA', () => {
    if (!loraSelect.value) return;
    const loras = $('fields').querySelector('[name=loras]');
    loras.value = [loras.value.trimEnd(), loraSelect.value + ' | 1'].filter(Boolean).join('\n');
  });
  addLora.hidden = true;
  const load = button('Load choices from SwarmUI', async () => {
    load.disabled = true;
    status.textContent = 'Loading SwarmUI choices…';
    try {
      const catalog = await api('swarm/catalog', {});
      if (!tools.isConnected) return;
      for (const key of ['model', 'sampler', 'scheduler', 'vae']) {
        const input = $('fields').querySelector('[name=' + key + ']');
        let picker = $('swarm-options-' + key);
        if (!picker) {
          picker = node('select');
          picker.id = 'swarm-options-' + key;
          picker.setAttribute('aria-label', 'Choose ' + key + ' from SwarmUI');
          picker.onchange = () => { if (picker.value) input.value = picker.value; };
          input.after(picker);
        }
        picker.replaceChildren(new Option('Choose from SwarmUI', ''), ...catalog[key].map(value => new Option(value, value)));
        picker.value = catalog[key].includes(input.value) ? input.value : '';
        picker.disabled = !catalog[key].length;
      }
      loraSelect.replaceChildren(new Option('Choose a LoRA', ''), ...catalog.loras.map(value => new Option(value, value)));
      loraPicker.hidden = addLora.hidden = !catalog.loras.length;
      status.textContent = 'Connected. Type or choose a value in each field.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      load.disabled = false;
    }
  });
  tools.append(load, status, loraPicker, addLora);
  fields.unshift(tools);
  editor(config.id && !duplicate ? 'Edit image configuration' : 'New image configuration',
    'image-configs', {id: duplicate ? undefined : config.id}, fields);
  load.click();
}

async function showSelectedImage() {
  const photo = completedImages.find(job => job.id === imageChoice) ?? completedImages[0];
  if (photo?.id === imageDisplayed) return;
  imageDisplayed = photo?.id;
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = undefined;
  const panel = $('image-display');
  panel.replaceChildren();
  if (!photo) return;

  const placeholder = node('p', 'Loading image…');
  panel.append(placeholder);
  try {
    const response = await fetch('/api/images/' + photo.id + '/asset', {headers: {'X-Session': token}});
    if (!response.ok) throw Error('Image unavailable');
    const blob = await response.blob();
    if (!placeholder.isConnected) return;
    imageUrl = URL.createObjectURL(blob);
    const image = node('img');
    image.src = imageUrl;
    image.alt = photo.prompt || photo.title;
    function enlarge() {
      if (imagePreview.open) return;
      previewImage.src = URL.createObjectURL(blob);
      previewImage.alt = image.alt;
      imagePreview.showModal();
    }
    const thumbnail = button('', event => {
      if (event.detail === 0) enlarge();
    }, 'image-thumbnail');
    thumbnail.setAttribute('aria-label', 'Enlarge generated image');
    thumbnail.title = 'Double-click to enlarge';
    thumbnail.ondblclick = enlarge;
    thumbnail.draggable = true;
    image.draggable = false;
    thumbnail.ondragstart = event => {
      event.dataTransfer.setData(GENERATED_IMAGE_TYPE, String(photo.id));
      event.dataTransfer.effectAllowed = 'copy';
    };
    thumbnail.append(image);
    const frame = node('div', '', 'image-action-frame');
    const actions = node('div', '', 'image-actions');
    actions.setAttribute('aria-label', 'Generated image actions');
    for (const [icon, title, action] of [
      ['✎', 'Edit prompt', () => editImagePrompt(photo, chatId)],
      ['↻', 'Regenerate image', () => manageImage(photo, 'regenerate', chatId)],
      ['×', 'Delete image', () => manageImage(photo, 'delete', chatId)],
      ['▣', 'Copy image', () => copyGeneratedImage(blob)]
    ]) {
      const control = button(icon, action);
      control.title = title;
      control.setAttribute('aria-label', title);
      actions.append(control);
    }
    frame.append(thumbnail, actions);
    panel.replaceChildren(frame);
  } catch {
    if (placeholder.isConnected) placeholder.textContent = 'Could not load image.';
  }
}

$('image-select').onchange = event => {
  imageChoice = Number(event.target.value);
  showSelectedImage();
};

async function refreshImages() {
  const chat = chatId;
  const generation = ++imagePoll;
  const status = $('image-status');
  const select = $('image-select');

  if (imageChat !== chat) {
    imageChat = chat;
    imageChoice = undefined;
    completedImages = [];
    $('image-picker').hidden = true;
    status.textContent = '';
    showSelectedImage();
  }

  try {
    const jobs = chat ? await api('chats/' + chat + '/images') : [];
    if (generation !== imagePoll || chat !== chatId) return;

    completedImages = jobs.filter(job => job.status === 'completed');
    const requested = jobs.find(job => job.id === requestedImages.get(chat));
    if (requested?.status === 'completed') {
      imageChoice = requested.id;
      requestedImages.delete(chat);
    } else if (requested && ['failed', 'interrupted'].includes(requested.status)) {
      requestedImages.delete(chat);
    }
    $('image-picker').hidden = !completedImages.length;
    const ids = completedImages.map(job => String(job.id));
    if (ids.join(',') !== Array.from(select.options, option => option.value).join(',')) {
      select.replaceChildren(...completedImages.map(job => new Option(job.title + ' · #' + job.id, job.id)));
    }
    select.value = completedImages.find(job => job.id === imageChoice)?.id ?? completedImages[0]?.id ?? '';
    showSelectedImage();

    const latest = jobs[0];
    const message = latest && latest.status !== 'completed'
      ? latest.title + ' · ' + (latest.error || latest.status)
      : latest ? '' : 'Generated images appear here.';
    if (status.textContent !== message) status.textContent = message;
  } catch {
    if (chat === chatId && generation === imagePoll) status.textContent = 'Could not load image jobs.';
  }
}

$('generate-image').onclick = () => {
  if (busy || !friend()) return;
  const person = friend();
  const config = state.image_configs.find(item => item.id === person.image_config_id);
  if (!config) {
    $('notice').textContent = 'Assign an image configuration in Edit friend first.';
    return;
  }
  const description = field('Describe what you want (optional)', 'description', '', 'textarea');
  const prompt = field('Positive prompt sent to SwarmUI', 'content', config.prefix, 'textarea');
  const promptInput = prompt.querySelector('textarea');
  promptInput.required = true;
  promptInput.maxLength = 3000;
  promptInput.rows = 6;
  const draft = button('Draft from conversation', async () => {
    const openEdit = edit;
    const save = $('editor-form').querySelector('[type=submit]');
    draft.disabled = save.disabled = true;
    $('form-error').textContent = 'Drafting prompt…';
    try {
      if (!chatId) {
        chatId = (await api('chats', {friend_id: person.id})).id;
        state = await api('state');
      }
      const result = await api('chats/' + chatId + '/images', {
        action: 'draft', friend_id: person.id, content: description.querySelector('textarea').value
      });
      if (edit === openEdit && $('editor').open) {
        promptInput.value = [config.prefix, result.prompt].filter(Boolean).join(', ').slice(0, 3000);
        $('form-error').textContent = '';
        promptInput.focus();
      }
    } catch (error) {
      if (edit === openEdit) $('form-error').textContent = error.message;
    } finally {
      draft.disabled = save.disabled = false;
    }
  });
  const negative = field('Negative prompt sent to SwarmUI', 'negative_edit', config.negativeprompt, 'textarea');
  negative.querySelector('textarea').maxLength = 3000;
  editor('Generate image', 'image-request', {friend_id: person.id, action: 'render', final_prompt: true},
    [description, draft, prompt, negative]);
  $('editor-form').querySelector('[type=submit]').textContent = 'Queue image';
};

setInterval(() => { if (chatId) refreshImages(); }, 2500);

async function storyLibrary() {
  const container = node('div', 'Loading stories…', 'story-list');
  editor('Stories', '', {}, [container]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
  try {
    const results = await api('stories');
    if (!container.isConnected) return;
    container.replaceChildren(...results.map(item => {
      const row = button('', () => openStory(item.id), 'story-row');
      row.append(node('strong', item.title), node('span', item.author + ' · Revision ' + item.revision, 'sub'));
      return row;
    }));
    if (!results.length) container.append(node('p', 'Use Save as story under a storyteller’s reply to start a draft.'));
  } catch (error) {
    container.textContent = error.message;
  }
}

async function openStory(id) {
  const previous = edit;
  try {
    const story = await api('stories/' + id);
    if (edit !== previous) return;
    if ($('editor').open) $('editor').close();
    storyEditor(story);
  } catch (error) {
    if ($('editor').open) $('form-error').textContent = error.message;
    else $('notice').textContent = error.message;
  }
}

function storyEditor(story, selectedRevision) {
  if (busy) return;
  const latest = story.revisions?.[0];
  const draft = story.revisions?.find(item => item.revision === selectedRevision) ?? latest ?? {
    title: story.source.content.split('\n').find(line => line.trim())?.replace(/^#+\s*/, '').slice(0, 80) ?? '',
    content: story.source.content
  };
  const title = field('Title', 'title', draft.title);
  const content = field('Story (Markdown)', 'content', draft.content, 'textarea');
  const titleInput = title.querySelector('input');
  const body = content.querySelector('textarea');
  titleInput.maxLength = 120;
  titleInput.required = true;
  body.maxLength = 80000;
  body.required = true;
  body.rows = 14;
  const fields = [node('p', 'Story by ' + story.author, 'sub')];
  if (latest) {
    const versions = node('label', 'Revision');
    const select = node('select');
    select.replaceChildren(...story.revisions.map(revision => new Option(
      'Revision ' + revision.revision + (revision === latest ? ' · Latest' : ''), revision.revision
    )));
    select.value = draft.revision;
    select.onchange = () => {
      const revision = story.revisions.find(item => item.revision === Number(select.value));
      titleInput.value = revision.title;
      body.value = revision.content;
    };
    versions.append(select);
    fields.push(versions, button('Illustrate story', async () => {
      const revision = story.revisions.find(item => item.revision === Number(select.value));
      if (titleInput.value !== revision.title || body.value !== revision.content) {
        $('form-error').textContent = 'Save your edits as a new revision before illustrating them.';
        return;
      }
      $('editor').close();
      storyIllustrations(story, revision);
    }));
  }
  fields.push(title, content, button('Export Markdown', () => {
    const storyTitle = titleInput.value.trim();
    if (!storyTitle || !body.value.trim()) {
      $('form-error').textContent = 'Enter a title and story before exporting.';
      return;
    }
    const markdown = '# ' + storyTitle + '\n\n' + body.value.trim() + '\n';
    const url = URL.createObjectURL(new Blob([markdown], {type: 'text/markdown;charset=utf-8'}));
    const anchor = node('a');
    anchor.href = url;
    anchor.download = 'Story - ' + storyTitle.replace(/[<>:"/\\|?*]/g, '-').slice(0, 100) + '.md';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  if (latest) fields.push(button('Delete story', async () => {
    if (!await confirmRemoval('Delete this story and all of its revisions?')) return;
    try {
      await api('stories/' + story.id, {delete: true, expected_revision: latest.revision});
      $('editor').close();
      storyLibrary();
    } catch (error) {
      $('form-error').textContent = error.message;
    }
  }));
  editor(latest ? 'Edit story' : 'Save as story', latest ? 'stories/' + story.id : 'stories',
    latest ? {expected_revision: latest.revision} : {source_id: story.source.id}, fields);
}

$('stories').onclick = () => { if (!busy) storyLibrary(); };

function storyIllustrations(story, revision) {
  const path = 'stories/' + story.id + '/revisions/' + revision.revision;
  const actors = node('select');
  const available = state.friends.filter(person => person.image_config_id);
  const actorLabel = node('label', 'Friend and assigned image configuration');
  actors.append(...available.map(person => {
    const config = state.image_configs.find(item => item.id === person.image_config_id);
    return new Option(person.name + ' · ' + (config?.title ?? 'Image configuration'), person.id);
  }));
  if (available.some(person => person.id === story.friend_id)) actors.value = story.friend_id;
  actorLabel.append(actors);
  const plans = node('div');
  const gallery = node('div');
  const renders = node('section', '', 'story-renders');
  renders.append(node('h3', 'Illustrations'), gallery);
  gallery.append(node('p', 'Queue a scene to start its first render.'));
  const note = node('p', '', 'sub');
  note.setAttribute('role', 'status');
  const count = revision.content.trim().split(/\r?\n[ \t]*\r?\n+/).length;
  const urls = [];
  let snapshot = '';
  let stopped = false;
  let polling = false;
  let queuedImageId;

  function sceneEditor(scene = {}, variation = false) {
    const card = node('section', '', 'story-scene');
    const paragraph = field('After paragraph', 'paragraph', scene.paragraph ?? 1, 'number');
    const title = field('Scene title', 'title', scene.title ?? '');
    const prompt = field('Visual prompt', 'prompt', scene.prompt ?? '', 'textarea');
    paragraph.querySelector('input').min = 1;
    paragraph.querySelector('input').max = count;
    title.querySelector('input').maxLength = 80;
    prompt.querySelector('textarea').maxLength = 2000;
    const queue = button(variation ? 'Queue new variation' : 'Queue illustration', async () => {
      queue.disabled = true;
      try {
        const result = await api(path + '/images', {
          friend_id: Number(actors.value),
          paragraph: Number(paragraph.querySelector('input').value),
          title: title.querySelector('input').value,
          prompt: prompt.querySelector('textarea').value, variation
        });
        queuedImageId = result.id;
        note.textContent = 'Illustration queued. Regenerate image becomes available when the render finishes.';
        card.remove();
        renders.scrollIntoView({block: 'nearest'});
        refresh();
      } catch (error) {
        note.textContent = error.message;
        queue.disabled = false;
      }
    });
    card.append(paragraph, title, prompt, queue);
    return card;
  }

  async function refresh() {
    if (stopped || polling) return;
    polling = true;
    try {
      const jobs = await api(path + '/images');
      if (stopped || snapshot === JSON.stringify(jobs)) return;
      snapshot = JSON.stringify(jobs);
      for (const url of urls.splice(0)) URL.revokeObjectURL(url);
      const activeParagraphs = new Set(jobs.filter(job =>
        ['queued', 'writing prompt', 'generating'].includes(job.status)).map(job => job.paragraph));
      const chosen = new Map();
      for (const job of jobs) {
        if (job.status !== 'completed') continue;
        if (!chosen.has(job.paragraph) || job.preferred || !chosen.get(job.paragraph).preferred) {
          chosen.set(job.paragraph, job);
        }
      }
      gallery.replaceChildren(...jobs.map(job => {
        const card = node('section', '', 'story-scene');
        card.id = 'story-render-' + job.id;
        card.append(node('strong', 'Paragraph ' + job.paragraph + ' · ' + job.title),
          node('p', job.error || job.status, 'sub'));
        const regenerate = button('Regenerate image', () => {
          const draft = sceneEditor({...job, prompt: job.scene_prompt ?? job.prompt ?? ''}, true);
          plans.append(draft);
          draft.querySelector('textarea').focus();
        });
        regenerate.disabled = !available.length || activeParagraphs.has(job.paragraph);
        if (activeParagraphs.has(job.paragraph)) regenerate.title = 'Available after the current render finishes';
        card.append(regenerate);
        if (job.status === 'completed') {
          if (chosen.get(job.paragraph)?.id === job.id) card.append(node('p', 'Included in export', 'sub'));
          else card.append(button('Use in export', async () => {
            try {
              await api(path + '/choose', {image_id: job.id});
              refresh();
            } catch (error) {
              note.textContent = error.message;
            }
          }));
          fetch('/api/story-images/' + job.id + '/asset', {headers: {'X-Session': token}})
            .then(response => {
              if (!response.ok) throw Error();
              return response.blob();
            })
            .then(blob => {
              if (stopped || !card.isConnected) return;
              const image = node('img');
              image.src = URL.createObjectURL(blob);
              urls.push(image.src);
              image.alt = job.title;
              card.append(image);
            }).catch(() => { if (!stopped && card.isConnected) card.append(node('p', 'Could not load illustration.')); });
        }
        return card;
      }));
      if (!jobs.length) gallery.append(node('p', 'Queue a scene to start its first render.'));
      const queued = $('story-render-' + queuedImageId);
      if (queued) {
        queued.scrollIntoView({block: 'nearest'});
        queuedImageId = undefined;
      }
    } catch (error) {
      if (!stopped) note.textContent = error.message;
    } finally {
      polling = false;
    }
  }

  const suggest = button('Suggest scenes', async () => {
    suggest.disabled = true;
    note.textContent = 'Planning scenes…';
    try {
      const {scenes} = await api(path + '/plan', {friend_id: Number(actors.value)});
      if (stopped) return;
      plans.replaceChildren(...scenes.map(scene => sceneEditor(scene)));
      note.textContent = 'Review each prompt before queuing it.';
    } catch (error) {
      note.textContent = error.message;
    } finally {
      suggest.disabled = false;
    }
  });
  const manual = button('Add scene manually', () => plans.append(sceneEditor()));
  suggest.disabled = manual.disabled = !available.length;
  const download = button('Export illustrated Markdown ZIP', async () => {
    download.disabled = true;
    try {
      const response = await fetch('/api/' + path + '/export', {headers: {'X-Session': token}});
      if (!response.ok) throw Error('Could not export this revision.');
      const url = URL.createObjectURL(await response.blob());
      const anchor = node('a');
      anchor.href = url;
      anchor.download = 'Story - ' + revision.title.replace(/[<>:"/\\|?*]/g, '-').slice(0, 100) + '.zip';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      note.textContent = error.message;
    } finally {
      download.disabled = false;
    }
  });

  editor('Illustrate story', '', {}, [
    node('p', revision.title + ' · Revision ' + revision.revision),
    available.length ? actorLabel : node('p', 'Assign an image configuration to a friend to start illustrating.'),
    suggest, manual, download, button('Back to story', () => {
      $('editor').close();
      storyEditor(story, revision.revision);
    }), note, renders, plans
  ]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
  const timer = setInterval(refresh, 2500);
  function stop() {
    stopped = true;
    clearInterval(timer);
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  }
  const dialog = $('editor');
  const opened = edit;
  function onClose() {
    if (dialog.open && edit === opened) return;
    dialog.removeEventListener('close', onClose);
    stop();
  }
  dialog.addEventListener('close', onClose);
  refresh();
}

function libraryBackupEditor() {
  const status = node('p', '', 'sub');
  status.setAttribute('role', 'status');
  const upload = field('Choose an AI Friends backup file', 'backup', '', 'file');
  const file = upload.querySelector('input');
  file.accept = '.sqlite3,.sqlite,.db';
  const download = button('Download library backup', async () => {
    download.disabled = true;
    status.textContent = 'Creating backup…';
    try {
      const response = await fetch('/api/backup', {headers: {'X-Session': token}});
      if (!response.ok) throw Error('Could not create the backup.');
      const url = URL.createObjectURL(await response.blob());
      const anchor = node('a');
      anchor.href = url;
      anchor.download = 'ai-friends-backup-' + new Date().toISOString().slice(0, 10) + '.sqlite3';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'Backup ready. Check your downloads.';
      await updatePending();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      download.disabled = false;
    }
  });
  const pending = node('p', '', 'sub');
  const restore = button('Stage restore', async () => {
    if (!file.files[0]) {
      status.textContent = 'Choose a backup file first.';
      return;
    }
    if (!await confirmRemoval('Replace this library with the selected backup on the next launch? AI Friends will save a copy of the current library first.')) return;
    restore.disabled = cancel.disabled = true;
    status.textContent = 'Validating backup…';
    try {
      const response = await fetch('/api/restore', {
        method: 'POST', headers: {'X-Session': token, 'Content-Type': 'application/octet-stream'}, body: file.files[0]
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      file.value = '';
      status.textContent = '';
      await updatePending();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      restore.disabled = cancel.disabled = false;
    }
  });
  const cancel = button('Cancel staged restore', async () => {
    try {
      await api('restore/cancel', {});
      await updatePending();
    } catch (error) {
      status.textContent = error.message;
    }
  });
  cancel.hidden = true;
  async function updatePending() {
    const result = await api('restore/status');
    cancel.hidden = !result.pending;
    pending.textContent = result.pending
      ? 'Restore staged. Stop AI Friends and start it again to apply the backup.'
      : '';
  }
  editor('Backup and restore', '', {}, [
    node('p', 'The backup includes your chats, friends, memories, stories, settings, and generated images. Keep the file somewhere private.'),
    download,
    node('h3', 'Restore a library'),
    upload, restore, pending, cancel, status
  ]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
  updatePending().catch(error => { status.textContent = error.message; });
}

function friendGroupEditor(group) {
  const members = state.friend_group_members.filter(row => row.group_id === group.id);
  const names = members.map(row => state.friends.find(person => person.id === row.friend_id)?.name).filter(Boolean);
  const entries = state.friend_group_memories.filter(row => row.group_id === group.id)
    .map(row => state.memories.find(item => item.id === row.memory_id)).filter(Boolean);
  editor(group.name, '', {}, [
    node('p', names.join(', ') || 'No members'),
    node('p', 'Each recipient can recall these shared memories in one-to-one chats.'),
    ...entries.map(item => button(item.content, () => {
      $('editor').close();
      memoryEditor(item);
    }, 'memory')),
    button('Add shared memory', () => {
      $('editor').close();
      memoryEditor({friend_id: members[0].friend_id, friend_group_id: group.id});
    })
  ]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
  if (!members.length) $('fields').lastElementChild.disabled = true;
}

$('friend-groups').onclick = () => {
  if (busy) return;
  editor('Friend groups', '', {}, [
    ...state.friend_groups.map(group => button(group.name, () => {
      $('editor').close();
      friendGroupEditor(group);
    })),
    button('Create friend group', () => {
      $('editor').close();
      editor('Create friend group', 'friend-groups', {}, [
        field('Group name', 'name'),
        node('p', 'Pick at least two friends. This group shares memories independently of chat membership.'),
        ...state.friends.map(person => field(person.name, 'member-' + person.id, false, 'checkbox'))
      ]);
    })
  ]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
};

function downloadToolFile(file, filename, mime) {
  const url = URL.createObjectURL(new Blob([file], {type: mime}));
  const link = node('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toolEditor(person, capability) {
  if (capability === 'web' && !state.tool_connections.web) {
    const link = node('a', 'Open Brave Search API dashboard');
    link.href = 'https://api-dashboard.search.brave.com/';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    editor('Set up web search', '', {}, [
      node('p', 'Create a Brave Search API key, set BRAVE_SEARCH_API_KEY in the environment that launches AI Friends, then restart.'),
      link
    ]);
    $('editor-form').querySelector('[type=submit]').hidden = true;
    return;
  }
  const output = node('div', '', 'tool-output');
  const status = node('p', '', 'sub');
  status.setAttribute('role', 'status');
  const source = field(
    ({web:'Search query', papers:'Research topic', link:'Public HTTPS link', document:'Document text',
      draft_email:'Recipient, purpose, and details', read_email:'Email text', presentation:'Topic, audience, and key points'})[capability],
    'content', '', ['web', 'papers', 'link'].includes(capability) ? 'text' : 'textarea'
  );
  const input = source.querySelector('input,textarea');
  const run = payload => api('tools/run', {friend_id: person.id, capability, ...payload});
  const extras = [];
  let eml = false, docx;
  input.addEventListener('input', () => { if (input.value) docx = undefined; });

  function show(result) {
    output.replaceChildren();
    if (result.text) {
      const text = node('div', '', 'tool-text');
      rich(text, result.text);
      output.append(text, button('Download text', () => downloadToolFile(result.text, 'ai-friends-text.md', 'text/markdown')));
    }
    if (result.file) output.append(button('Download ' + result.filename, () =>
      downloadToolFile(result.file, result.filename, result.mime)));
    if (result.results) {
      if (!result.results.length) output.append(node('p', 'No results found.'));
      for (const item of result.results) {
        const card = node('article', '', 'story-scene');
        let url;
        try { url = new URL(item.url); } catch {}
        if (url && ['https:', 'http:'].includes(url.protocol)) {
          const link = node('a', item.title);
          link.href = url.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          card.append(link);
        } else card.append(node('strong', item.title));
        if (item.description) card.append(node('p', item.description));
        output.append(card);
      }
    }
  }

  async function perform(action, buttonElement) {
    buttonElement.disabled = true;
    status.textContent = 'Working…';
    try {
      const result = await action();
      status.textContent = '';
      return result;
    } catch (error) {
      status.textContent = error.message;
      return undefined;
    } finally {
      buttonElement.disabled = false;
    }
  }

  if (['document', 'read_email'].includes(capability)) {
    const upload = field(capability === 'read_email' ? 'Open an email or text file' : 'Open a text or Word document', '', '', 'file');
    const picker = upload.querySelector('input');
    picker.accept = capability === 'read_email' ? '.eml,.txt' : '.txt,.md,.csv,.log,.json,.docx';
    picker.onchange = async () => {
      try {
        const file = picker.files[0];
        if (!file) return;
        if (file.size > 300000) throw Error('Choose a document under 300 KB.');
        if (capability === 'document' && /\.docx$/i.test(file.name)) {
          const reader = new FileReader();
          docx = await new Promise((resolve, reject) => {
            reader.onload = () => resolve(reader.result.split(',', 2)[1]);
            reader.onerror = () => reject(Error('Could not read the Word file.'));
            reader.readAsDataURL(file);
          });
          input.value = '';
        } else {
          input.value = await file.text();
          docx = undefined;
        }
        eml = /\.eml$/i.test(file.name);
        status.textContent = file.name + ' loaded.';
      } catch (error) { status.textContent = error.message; }
    };
    extras.push(upload);
  }

  if (capability === 'read_email') {
    const inbox = button('List recent inbox messages', async () => {
      const result = await perform(() => run({action:'list'}), inbox);
      if (!result) return;
      output.replaceChildren(...result.mail.map(mail => button(mail.title + ' · ' + mail.description, async event => {
        const mailButton = event.currentTarget;
        const confirmed = await confirmRemoval('Summarize this email with ' + person.name + ' using ' + person.provider + '?');
        if (!confirmed) return;
        const selected = await perform(() => run({uid:mail.id}), mailButton);
        if (selected) show(selected);
      })));
      if (!result.mail.length) output.append(node('p', 'No inbox messages were found.'));
    });
    extras.push(inbox);
  }

  if (capability === 'calendar') {
    const kind = node('select');
    kind.append(new Option('Calendar event','event'), new Option('Task','task'));
    const type = node('label','Type');
    type.append(kind);
    const title = field('Title', 'title');
    const start = field('Date and time (your local timezone)', 'start', '', 'datetime-local');
    const minutes = field('Event duration in minutes', 'minutes', 30, 'number');
    async function loadSchedule() {
      const {schedule} = await run({action:'list'});
      output.replaceChildren(...schedule.map(entry => {
        const card = node('article', '', 'story-scene');
        card.append(node('strong', entry.title),
          node('p', new Date(entry.start).toLocaleString() + (entry.done ? ' · Done' : ''), 'sub'),
          button('Download calendar file', async () => {
            try {
              const result = await run({action:'download', id:entry.id});
              downloadToolFile(result.file, result.filename, result.mime);
            } catch (error) { status.textContent = error.message; }
          }));
        if (!entry.done && entry.kind === 'task') card.append(button('Mark done', async () => {
          try { await run({action:'done', id:entry.id}); await loadSchedule(); }
          catch (error) { status.textContent = error.message; }
        }));
        return card;
      }));
    }
    const save = button('Add to local schedule', async () => {
      const date = new Date(start.querySelector('input').value);
      if (Number.isNaN(date.valueOf())) {
        status.textContent = 'Choose a date and time.';
        return;
      }
      const result = await perform(() => run({action:'schedule', title:title.querySelector('input').value,
        kind:kind.value, start:date.toISOString(), minutes:minutes.querySelector('input').value}), save);
      if (result) loadSchedule().catch(error => {status.textContent=error.message;});
    });
    editor(state.capabilities[capability], 'tools/run', {}, [type,title,start,minutes,save,
      node('p','Download an .ics file to import into your calendar app.'),status,output]);
    loadSchedule().catch(error => {status.textContent=error.message;});
  } else {
    const execute = button('Run tool', async () => {
      const result = await perform(() => run({content: input.value, eml, docx}), execute);
      if (result) show(result);
    });
    editor(state.capabilities[capability], 'tools/run', {}, [
      node('p', person.name + ' · ' + person.provider, 'sub'), source, ...extras, execute, status, output
    ]);
  }
  $('editor-form').querySelector('[type=submit]').hidden = true;
}

$('friend-tools').onclick = () => {
  if (busy || !state) return;
  const person = friend();
  if (!person) {
    editor('Friend tools', '', {}, [
      node('p', 'Add a friend, then choose their tools under Capabilities.'),
      button('Add friend', () => {
        $('editor').close();
        friendEditor();
      }, 'primary')
    ]);
    $('editor-form').querySelector('[type=submit]').hidden = true;
    return;
  }
  const enabled = JSON.parse(person.capabilities || '[]').filter(key => !(state.settings.disabled_tools ?? []).includes(key));
  editor(person.name + ' · Tools', '', {}, enabled.length ? enabled.map(key => button(state.capabilities[key], () => {
    $('editor').close();
    toolEditor(person, key);
  })) : [node('p', 'Enable tools in Edit friend → Capabilities.'), button('Edit friend', () => {
    $('editor').close();
    friendEditor(person);
  })]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
};

$('tool-library').onclick = () => {
  if (!state || busy) return;
  const disabled = state.settings.disabled_tools ?? [];
  const defaults = state.settings.tool_defaults ?? [];
  const tools = Object.entries(state.capabilities).map(([key, label]) => {
    const card = node('section', '', 'story-scene');
    const available = field('Available in AI Friends', 'available-' + key, !disabled.includes(key), 'checkbox');
    const defaultChoice = field('Assign to new friends', 'default-' + key, defaults.includes(key), 'checkbox');
    const availability = available.querySelector('input');
    const defaultInput = defaultChoice.querySelector('input');
    const sync = () => {
      defaultInput.disabled = !availability.checked;
      if (!availability.checked) defaultInput.checked = false;
    };
    availability.onchange = sync;
    sync();
    card.append(node('strong', label), available, defaultChoice);
    if (key === 'web') card.append(node('p', state.tool_connections.web
      ? 'Brave Search key configured.' : 'Web search needs BRAVE_SEARCH_API_KEY at launch.', 'sub'));
    if (key === 'read_email') card.append(node('p', state.tool_connections.read_email
      ? 'IMAP credentials configured.' : 'Configure IMAP to read your inbox. EML files work without it.', 'sub'));
    return card;
  });
  editor('Tool library', 'tools/catalog', {}, tools);
};

$('about').onclick = () => {
  if (!state) return;
  const version = state.version;
  const components = node('dl', '', 'about-version');
  for (const [label, key] of [['Major','major'], ['Minor','minor'], ['Revision','revision'], ['Build','build']]) {
    components.append(node('dt', label), node('dd', String(version[key])));
  }
  const brand = node('div', '', 'about-brand');
  if (state.academy_logo) {
    const logo = node('img');
    logo.src = '/vs-life-academy.png';
    logo.alt = 'VS Life Academy logo';
    brand.append(logo);
  }
  brand.append(node('p', 'Developed by Vijay Sridhara for VS Life Academy.'));
  editor('About AI Friends', '', {}, [brand, node('p', 'Version ' + version.number), components]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
};


$('search-web').onclick = () => {
  const person = friend();
  if (person && !busy) toolEditor(person, 'web');
};

function hasPhotoDraft() {
  return !$('photo-draft').hidden;
}

function photoDraftText() {
  return hasPhotoDraft() ? $('photo-description').value.trim() : '';
}

function setPhotoDraft(description, photo = undefined, show = Boolean(description)) {
  photoDraftImage = photo;
  $('photo-description').value = description;
  $('photo-draft').hidden = !show;
  $('message').required = !show;
}

function photoReaderReady(needsVision = true) {
  const person = friend();
  if (!person || activeGroup() || busy || discussionLocked() || photoReading) return false;
  if (person.provider !== 'ollama') {
    $('notice').textContent = 'Photo reading requires a one-to-one friend using local Ollama.';
    return false;
  }
  if (needsVision && !person.vision_model) {
    const modelField = field('Local Ollama vision model', 'vision_model', 'qwen3-vl:2b');
    const picker = ollamaPicker(modelField.querySelector('input'));
    editor('Set up photo reading', 'friends/' + person.id + '/vision-model', {}, [
      node('p', 'Choose a downloaded vision model. This setting only affects photo reading.'),
      modelField, picker.panel
    ]);
    picker.load();
    return false;
  }
  return true;
}

let nextPhotoMode = 'vision';

function openPhotoDraft(description, photo) {
  setPhotoDraft(description, photo, true);
  if (!$('message').value.trim()) $('message').value = PHOTO_INTRO;
  $('notice').textContent = '';
  render();
  $('photo-description').focus();
}

$('attach-photo').onclick = () => {
  if (!photoReaderReady(false)) return;
  if (hasPhotoDraft()) {
    setPhotoDraft('');
    if ($('message').value === PHOTO_INTRO) $('message').value = '';
    render();
    return;
  }
  function chooseFile(mode) {
    $('editor').close();
    if (mode === 'vision' && !photoReaderReady()) return;
    nextPhotoMode = mode;
    $('photo-file').click();
  }
  editor('Attach photo', '', {}, [
    button('Read a photo with vision', () => chooseFile('vision')),
    button('Attach a photo and describe it myself', () => chooseFile('manual')),
    button('Describe a fictional photo', () => {
      $('editor').close();
      openPhotoDraft('');
    })
  ]);
  $('editor-form').querySelector('[type=submit]').hidden = true;
};

$('photo-file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) attachPhotoFile(file, nextPhotoMode === 'manual');
};

async function attachPhotoFile(file, manual = !friend()?.vision_model) {
  if (!photoReaderReady(!manual)) return;
  const selection = ++photoSelection;
  const owner = friendId;
  photoReading = true;
  render();
  $('notice').textContent = manual ? 'Preparing photo…' : 'Reading photo with the local vision model…';
  try {
    if (file.size > 15000000) throw Error('Choose a photo under 15 MB.');
    const bitmap = await createImageBitmap(file);
    const edge = 1080;
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = node('canvas');
    canvas.width = canvas.height = edge;
    const context = canvas.getContext('2d', {alpha:false});
    context.fillStyle = '#000';
    context.fillRect(0, 0, edge, edge);
    context.drawImage(bitmap, Math.floor((edge - width) / 2), Math.floor((edge - height) / 2), width, height);
    bitmap.close();
    let photo = canvas.toDataURL('image/jpeg', .8).split(',')[1];
    for (const quality of [.65, .5, .35]) {
      if (photo.length <= 699052) break;
      photo = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    }
    canvas.width = canvas.height = 0;
    if (!photo || photo.length > 699052) throw Error('Choose a smaller photo.');
    if (selection !== photoSelection) return;
    const description = manual ? '' : (await api('photos/describe', {friend_id:owner, photo})).description;
    if (selection !== photoSelection) return;
    openPhotoDraft(description, photo);
  } catch (error) {
    if (selection === photoSelection) $('notice').textContent = error.message;
  } finally {
    if (selection === photoSelection) {
      photoReading = false;
      render();
    }
  }
}

const photoHistoryDialog = $('photo-history-preview');
let photoHistoryRequest;

photoHistoryDialog.addEventListener('close', () => {
  photoHistoryRequest?.abort();
  photoHistoryRequest = undefined;
  const picture = $('photo-history-image');
  if (picture.hasAttribute('src')) URL.revokeObjectURL(picture.src);
  picture.removeAttribute('src');
  picture.hidden = true;
});

async function showPhotoDescription(item) {
  if (photoHistoryDialog.open) return;
  const description = $('photo-history-description');
  description.textContent = item.photo_description || 'No description is available.';
  description.hidden = Boolean(item.has_photo);
  const status = $('photo-history-status');
  status.hidden = false;
  status.textContent = item.has_photo ? 'Loading photo…' : 'This entry has a description only.';
  photoHistoryDialog.showModal();
  if (!item.has_photo) return;

  const request = new AbortController();
  photoHistoryRequest = request;
  try {
    const response = await fetch('/api/chats/' + chatId + '/messages/' + item.id + '/photo', {
      headers: {'X-Session': token}, signal: request.signal
    });
    if (!response.ok) throw Error('This photo is no longer available.');
    const blob = await response.blob();
    if (request !== photoHistoryRequest || !photoHistoryDialog.open) return;
    const picture = $('photo-history-image');
    picture.src = URL.createObjectURL(blob);
    picture.hidden = false;
    status.hidden = true;
  } catch (error) {
    if (request === photoHistoryRequest && photoHistoryDialog.open) {
      status.textContent = error.message;
      description.hidden = false;
    }
  }
}

function syncPersonality(person) {
  if (personalityFriend === person.id) return;
  personalityFriend = person.id;
  const pending = personalitySaves.get(person.id);
  $('personality-text').value = pending?.text ?? person.personality;
  $('personality-status').textContent = pending?.status ?? 'Changes save automatically.';
  closePersonality();
}

function closePersonality() {
  $('personality-panel').hidden = true;
  $('personality-button').setAttribute('aria-expanded', 'false');
}

function openPersonality() {
  if (!friend()) return;
  $('personality-panel').hidden = false;
  $('personality-button').setAttribute('aria-expanded', 'true');
}

async function savePersonality(id) {
  const draft = personalitySaves.get(id);
  if (!draft || draft.saving || !draft.text.trim()) return;
  clearTimeout(draft.timer);
  draft.saving = true;
  const submitted = draft.text;
  try {
    const result = await api('friends/' + id + '/personality', {personality: submitted});
    const person = state.friends.find(item => item.id === id);
    if (person) person.personality = result.personality;
    draft.status = draft.text === submitted ? 'Saved' : 'Saving…';
  } catch (error) {
    draft.status = error.message;
  } finally {
    draft.saving = false;
    if (personalityFriend === id) $('personality-status').textContent = draft.status;
    if (draft.text !== submitted && draft.text.trim()) savePersonality(id);
    else if (draft.status === 'Saved') personalitySaves.delete(id);
  }
}

$('quick-personality').onpointerenter = openPersonality;
$('quick-personality').onpointerleave = () => {
  if (!$('quick-personality').contains(document.activeElement)) closePersonality();
};
$('quick-personality').onfocusout = event => {
  if (!$('quick-personality').contains(event.relatedTarget) && !$('quick-personality').matches(':hover')) closePersonality();
};
$('quick-personality').onkeydown = event => {
  if (event.key === 'Escape') {
    closePersonality();
    $('personality-button').focus();
  }
};
$('personality-button').onclick = () => {
  openPersonality();
  $('personality-text').focus();
};
$('personality-text').oninput = event => {
  const id = personalityFriend;
  const draft = personalitySaves.get(id) ?? {};
  clearTimeout(draft.timer);
  draft.text = event.target.value;
  draft.status = draft.text.trim() ? 'Saving…' : 'Personality cannot be empty.';
  personalitySaves.set(id, draft);
  $('personality-status').textContent = draft.status;
  if (draft.text.trim()) draft.timer = setTimeout(() => savePersonality(id), 450);
};
$('personality-text').onblur = () => savePersonality(personalityFriend);

$('erase-friend-memory').onclick = async () => {
  const person = friend();
  if (!person || busy) return;
  if (!await confirmRemoval('Erase ' + person.name + '’s private chats, memories, and images? Other friends keep their shared copies.')) return;
  try {
    await api('friends/' + person.id + '/cleanup', {scope:'erase'});
    state = await api('state');
    await select(person.id);
    $('notice').textContent = person.name + '’s private chats, memories, and images were erased.';
  } catch (error) {
    $('notice').textContent = error.message;
  }
};

function editImagePrompt(image, conversation) {
  if (busy || !friend()) return;
  const config = state.image_configs.find(item => item.id === friend().image_config_id);
  if (!config) {
    $('notice').textContent = 'Assign an image configuration in Edit friend first.';
    return;
  }
  const prompt = field('Positive prompt', 'content', image.prompt, 'textarea');
  const negative = field('Negative prompt', 'negative_edit', config.negativeprompt, 'textarea');
  prompt.querySelector('textarea').required = true;
  editor('Edit image prompt', 'chats/' + conversation + '/images',
    {friend_id:friendId, action:'render', source_image_id:image.id}, [
      node('p', 'Image configuration: ' + config.title, 'sub'), prompt, negative
    ]);
  $('editor-form').querySelector('[type=submit]').textContent = 'Generate new image';
}

async function manageImage(image, action, conversation) {
  if (!friend()) return;
  const person = friendId;
  if (action === 'delete' && !await confirmRemoval('Delete this generated image?')) return;
  try {
    const path = 'chats/' + conversation + '/images';
    if (action === 'delete') await api(path + '/' + image.id + '/delete', {});
    else {
      const queued = await api(path, {friend_id:person, action:'render', source_image_id:image.id});
      requestedImages.set(conversation, queued.id);
    }
    refreshImages();
    $('notice').textContent = action === 'delete' ? 'Image deleted.' : 'New variation queued.';
  } catch (error) {
    $('notice').textContent = error.message;
  }
}

async function copyGeneratedImage(blob) {
  try {
    const png = blob.type === 'image/png' ? blob : (async () => {
      const bitmap = await createImageBitmap(blob);
      const canvas = node('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      return new Promise((resolve, reject) => canvas.toBlob(file => file ? resolve(file) : reject(Error()), 'image/png'));
    })();
    await navigator.clipboard.write([new ClipboardItem({'image/png': png})]);
    $('notice').textContent = 'Image copied to clipboard.';
  } catch {
    $('notice').textContent = 'Could not copy the image. Check the browser clipboard permission.';
  }
}

const GENERATED_IMAGE_TYPE = 'application/x-ai-friends-generated-image';
const composer = $('composer');

function transferableImage(transfer) {
  return Array.from(transfer?.items ?? []).find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile()
    ?? Array.from(transfer?.files ?? []).find(file => file.type.startsWith('image/'));
}

composer.addEventListener('paste', event => {
  const file = transferableImage(event.clipboardData);
  if (file && !activeGroup()) {
    event.preventDefault();
    attachPhotoFile(file);
  }
});

composer.addEventListener('dragover', event => {
  const types = Array.from(event.dataTransfer?.types ?? []);
  if (!activeGroup() && (types.includes(GENERATED_IMAGE_TYPE) || types.includes('Files'))) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    composer.classList.add('photo-drop');
  }
});

composer.addEventListener('dragleave', event => {
  if (!composer.contains(event.relatedTarget)) composer.classList.remove('photo-drop');
});

composer.addEventListener('drop', async event => {
  composer.classList.remove('photo-drop');
  if (activeGroup()) return;
  const imageId = event.dataTransfer?.getData(GENERATED_IMAGE_TYPE);
  const file = transferableImage(event.dataTransfer);
  if (!imageId && !file) return;
  event.preventDefault();
  if (file) {
    attachPhotoFile(file);
    return;
  }
  if (!/^\d+$/.test(imageId) || !photoReaderReady(false)) return;
  const conversation = chatId;
  const person = friendId;
  try {
    const response = await fetch('/api/images/' + imageId + '/asset', {headers: {'X-Session': token}});
    if (!response.ok) throw Error('Could not attach the generated image.');
    const image = await response.blob();
    if (chatId === conversation && friendId === person) attachPhotoFile(image);
  } catch (error) {
    if (chatId === conversation && friendId === person) $('notice').textContent = error.message;
  }
});

for (const dialog of document.querySelectorAll('dialog')) {
  function outside(event) {
    const bounds = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom);
  }
  let startedOutside = false;
  dialog.addEventListener('pointerdown', event => { startedOutside = outside(event); });
  dialog.addEventListener('click', event => {
    if (startedOutside && outside(event)) dialog.close();
    startedOutside = false;
  });
}
document.addEventListener('pointerdown', event => {
  if (!$('quick-personality').contains(event.target)) closePersonality();
});
