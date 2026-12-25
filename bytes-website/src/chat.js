// The site's own chat (the Bytes bot, clientId "default"), used by the homepage and the AI chatbot page
import PLAN_DATA from '../public/plans.json';

// The messages shown in this tab
const chatHistory = [];

// The homepage's chat floats over the page and opens from a button. The AI chatbot page builds the chat into
// the page instead (no button), and passes:
//   sessionKey  its own conversation, so a chat begun on the homepage doesn't carry on in it (and the reverse)
//   choices     its own quick questions, shown when a chat opens in place of the bot's services:
//               { label } sends the label as the visitor's message; { label, href } is a link
//   unavailableMessage  what to say when the chat can't be reached
export function initChatbot({ sessionKey = 'bytesfx_chat_default', choices: pageChoices = null, unavailableMessage = CHAT_DOWN } = {}) {
  const btnOpen = document.getElementById('btnOpenChat');
  const btnClose = document.getElementById('btnCloseChat');
  const chatWindow = document.getElementById('chatbot-window');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');

  if (!chatWindow) return;
  storageKey = sessionKey;
  try { chatSessionId = sessionStorage.getItem(storageKey); } catch (_) { chatSessionId = null; /* storage blocked */ }
  if (btnOpen) initFloating({ btnOpen, btnClose, chatWindow, chatInput });

  // One message has a character limit (plans.json "chat"; the server enforces it too).
  // The count appears for the last fifth, so a pasted text that was cut short is not a surprise.
  const chatCount = document.getElementById('chatCount');
  const maxChars = PLAN_DATA.chat.messageChars;
  const showCount = () => {
    if (!chatInput || !chatCount) return;
    const left = maxChars - chatInput.value.length;
    chatCount.hidden = left > maxChars / 5;
    chatCount.classList.toggle('at-limit', left <= 0);
    chatCount.textContent = left > 0 ? `${left} character${left === 1 ? '' : 's'} left` : `Limit reached: ${maxChars} characters`;
  };
  if (chatInput) {
    chatInput.maxLength = maxChars;
    chatInput.addEventListener('input', showCount);
  }

  // The services, offered as buttons under the greeting when a chat opens. Only for a new chat: a tap sent in
  // the middle of an earlier conversation would be read as the answer to a later question (a name, a timeline).
  const chatMessages = document.getElementById('chat-messages');
  let choices = null;
  let started = false;
  // A page can keep its way to sign up in the chat once the choices go (#chatGo, above the text box)
  const chatGo = document.getElementById('chatGo');
  const showGo = () => { if (chatGo) chatGo.hidden = false; };
  const hideChoices = () => { choices?.remove(); choices = null; showGo(); };
  const canOffer = () => !started && !chatSessionId && chatMessages && chatInput;
  const newChoices = (label) => {
    choices = document.createElement('div');
    choices.className = 'chat-choices';
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', label);
  };
  const addChoice = (label, onTap, extra) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = extra ? `chat-choice ${extra}` : 'chat-choice';
    btn.textContent = label; // text only: a service name can never become HTML
    btn.addEventListener('click', onTap);
    choices.appendChild(btn);
  };
  const showChoices = (services) => {
    if (!canOffer() || !services.length) return;
    const greeting = chatMessages.querySelector('.bot-message p');
    // One line, so the question and the three default services fit the window without scrolling
    if (greeting) greeting.textContent = 'Hi! How can we help?';
    newChoices('What you need');
    services.forEach((service) => addChoice(service, () => send(service)));
    // Named as the contact form's last option, so the chat's choices match the form's
    addChoice('Other / not sure', () => chatInput.focus(), 'chat-choice-other');
    chatMessages.appendChild(choices);
  };
  // A page's own questions. The greeting stays the page's, and the text box is always in view for anything else.
  const showPageChoices = () => {
    if (!canOffer()) return;
    newChoices('Questions to ask');
    pageChoices.forEach((c) => {
      if (!c.href) { addChoice(c.label, () => send(c.label)); return; }
      const a = document.createElement('a');
      a.className = 'chat-choice chat-choice-go';
      a.href = c.href;
      a.textContent = c.label;
      choices.appendChild(a);
    });
    chatMessages.appendChild(choices);
  };
  if (pageChoices?.length) {
    showPageChoices();
    if (!choices) showGo(); // a conversation carried on from earlier in this tab gets no choices
  }
  // The list comes from the bot's settings. If it can't be read, the chat opens as before, with no buttons.
  else if (!chatSessionId) {
    fetch(`${CHAT_API_URL}/public/config?clientId=default`)
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => { showAiNote(cfg?.usesAi); return cfg; })
      .then((cfg) => showChoices((Array.isArray(cfg?.services) ? cfg.services : []).filter((s) => typeof s === 'string' && s.trim()).slice(0, 8)))
      .catch(() => { /* no buttons */ });
  }

  // One visitor message, typed or tapped. The choices go at once, so a second tap can't send again.
  const send = async (message, typed = false) => {
    if (!chatInput || chatInput.disabled) return;
    started = true;
    hideChoices();
    describeInput(false);

    // Add user message
    addChatMessage(message, 'user');
    chatInput.value = '';
    showCount();

    // Block new messages until this reply lands so history stays in order
    chatInput.disabled = true;

    // Show typing indicator
    showTypingIndicator();

    // Generate response
    const response = await generateChatResponse(message, unavailableMessage);
    removeTypingIndicator();
    addChatMessage(response, 'bot');

    chatInput.disabled = false;
    // Back to the text box for the next message. Where the keyboard is on screen, only after a typed message:
    // after a tapped choice it would come up over the reply.
    if (typed || !keyboardOnScreen()) chatInput.focus();
  };

  // Handle form submission
  chatForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const message = chatInput?.value?.trim();
    if (message) send(message, true);
  });
}

// A phone or tablet brings up its keyboard when the text box is selected, and the keyboard covers half the
// screen. There the text box is selected only when the visitor asks for it: by tapping it or "Other / not sure",
// or by sending a message they typed. With a mouse it is selected as soon as the chat opens.
const keyboardOnScreen = () => window.matchMedia('(pointer: coarse)').matches;

// The floating chat: a button opens it and its × closes it
function initFloating({ btnOpen, btnClose, chatWindow, chatInput }) {
  // On a phone the chat fills the screen, but the keyboard covers the lower part of it and the page is not made
  // shorter for it. The chat is sized to the part still in view (the phone rule in style.css reads these two
  // values), so the header stays at the top and the text box sits on the keyboard.
  const view = window.visualViewport;
  let viewHeight = 0;
  const fitToView = () => {
    if (!view) return;
    // Closed, or zoomed by hand (which also changes the part in view): back to the whole screen
    if (chatWindow.classList.contains('hidden') || Math.abs(view.scale - 1) > 0.01) {
      chatWindow.style.removeProperty('--chat-top');
      chatWindow.style.removeProperty('--chat-height');
      viewHeight = 0;
      return;
    }
    chatWindow.style.setProperty('--chat-top', `${view.offsetTop}px`);
    chatWindow.style.setProperty('--chat-height', `${view.height}px`);
    // The keyboard came up: keep what the visitor is answering in view, which is the question above the choices
    // or the last message
    const messages = document.getElementById('chat-messages');
    if (messages && view.height < viewHeight) messages.scrollTop = messages.querySelector('.chat-choices') ? 0 : messages.scrollHeight;
    viewHeight = view.height;
  };
  view?.addEventListener('resize', fitToView);
  view?.addEventListener('scroll', fitToView);

  // Open chatbot
  btnOpen.addEventListener('click', () => {
    chatWindow.classList.remove('hidden');
    btnOpen.classList.add('hidden');
    if (!keyboardOnScreen()) chatInput?.focus();
    fitToView();
  });

  // Close chatbot. The text box is let go, so the keyboard goes with the chat.
  btnClose?.addEventListener('click', () => {
    chatWindow.classList.add('hidden');
    btnOpen.classList.remove('hidden');
    chatInput?.blur();
    fitToView();
  });
}

// The pages say from the start that AI writes the replies (#chatAiNote). The note goes only when the server says that
// this bot is not using AI, and comes back if that changes. An answer that doesn't say leaves it as it was.
function showAiNote(usesAi) {
  const note = document.getElementById('chatAiNote');
  if (!note || typeof usesAi !== 'boolean' || note.hidden === !usesAi) return;
  note.hidden = !usesAi;
  describeInput(usesAi);
}

// What a screen reader says with the text box. It is selected again after every reply, so the note is part of it only
// until the next message.
function describeInput(withNote) {
  document.getElementById('chatInput')?.setAttribute('aria-describedby', withNote ? 'chatAiNote chatCount' : 'chatCount');
}

function addChatMessage(text, sender) {
  const chatMessages = document.getElementById('chat-messages');
  if (!chatMessages) return;

  const messageDiv = document.createElement('div');
  messageDiv.className = `chat-message ${sender === 'user' ? 'user-message' : 'bot-message'}`;

  const p = document.createElement('p');
  // Show the link, but keep the raw [LINKEDIN_BUTTON] token in history for the API.
  // Built from text nodes and https links only, so a reply can never become HTML.
  text.replace('[LINKEDIN_BUTTON]', LINKEDIN_URL).split(/(https:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/).forEach((part) => {
    if (sender !== 'bot' || !/^https:\/\//.test(part)) { p.appendChild(document.createTextNode(part)); return; }
    const a = document.createElement('a');
    a.href = part;
    a.className = 'chat-link';
    a.textContent = part.replace(/^https:\/\//, '');
    if (a.origin === location.origin && a.pathname === location.pathname && a.hash) {
      // A place on this page (the contact form, the plans): close a floating chat and go there. A chat built
      // into the page has no × and stays where it is.
      a.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('btnCloseChat')?.click();
        document.getElementById(a.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
      });
    } else {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    p.appendChild(a);
  });
  messageDiv.appendChild(p);

  chatMessages.appendChild(messageDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;

  // Store in history
  chatHistory.push({ sender, text, timestamp: Date.now() });
}

function showTypingIndicator() {
  const chatMessages = document.getElementById('chat-messages');
  if (!chatMessages) return;

  const typingDiv = document.createElement('div');
  typingDiv.className = 'chat-message bot-message typing-indicator';
  typingDiv.id = 'typingIndicator';
  typingDiv.innerHTML = '<span></span><span></span><span></span>';

  chatMessages.appendChild(typingDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function removeTypingIndicator() {
  document.getElementById('typingIndicator')?.remove();
}

const CHAT_API_URL = 'https://ai.bytesfx.com';
const LINKEDIN_URL = 'https://www.linkedin.com/in/fbmacagba/';

// The conversation is kept on the server; this tab only holds its opaque id, under the page's key (initChatbot)
let storageKey = 'bytesfx_chat_default';
let chatSessionId = null;

// Shown when the chat server can't be reached or returns an error. Nothing the visitor types is saved then, so it asks
// for nothing and sends them to the contact form. The demo on the AI chatbot page gives its own message.
const CHAT_DOWN = "The chat isn't available right now. Please use the contact form and the team will reply by email: https://web.bytesfx.com/#contact";

async function generateChatResponse(userMessage, unavailableMessage) {
  try {
    const res = await fetch(CHAT_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: userMessage, clientId: 'default', sessionId: chatSessionId })
    });
    const data = await res.json();
    showAiNote(data.usesAi);
    if (data.sessionId && data.sessionId !== chatSessionId) {
      chatSessionId = data.sessionId;
      try { sessionStorage.setItem(storageKey, chatSessionId); } catch (_) { /* storage blocked */ }
    }
    if (res.ok && data.response) {
      return data.response;
    }
  } catch (err) {
    console.error('Chat API error:', err);
  }

  return unavailableMessage;
}
