import { initializeApp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js";
import {
  connectAuthEmulator,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import {
  connectFirestoreEmulator,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { createBoardController } from "./editor.js";
import { firebaseConfig } from "./firebase-config.js";
import {
  createBoard,
  deleteBoard,
  getBoard,
  inviteEmail,
  joinBoard,
  listenBoard,
  listenBoards,
  listenPresence,
  openScene,
  removeMember,
  renameBoard,
  revokeInvite,
  setLinkSharing,
  clearPresence,
  writePresence,
} from "./store.js";

const localHost = ["localhost", "127.0.0.1"].includes(location.hostname);
let useEmulator = false;

function configIsPlaceholder(config) {
  return !(config && config.apiKey && config.appId && config.projectId);
}

const root = document.querySelector("#root");
const provider = new GoogleAuthProvider();
provider.addScope("email");
provider.setCustomParameters({ prompt: "select_account" });

let user = null;
let db = null;
let auth = null;
let stopBoards = () => {};
let stopBoard = () => {};
let scene = null;
let editor = null;
let boards = [];
let openId = null;
let currentBoard = null;
let people = [];
let stopPresence = () => {};
let presenceTimer = 0;

boot();

async function boot() {
  renderShell("Loading…");
  const config = await loadConfig();
  if (!config) {
    renderSetup();
    return;
  }
  useEmulator = config.projectId === "demo-whiteboard";
  const app = initializeApp(config);
  auth = getAuth(app);
  if (useEmulator) connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  db = makeDb(app);
  if (useEmulator) connectFirestoreEmulator(db, "127.0.0.1", 8080);
  try {
    await getRedirectResult(auth);
  } catch (err) {
    toast(humanError(err));
  }
  onAuthStateChanged(auth, (next) => {
    user = next;
    if (!user) {
      teardown();
      renderLogin();
      return;
    }
    if (!user.email) {
      renderMessage("This Google account has no email, so a board cannot be opened.");
      return;
    }
    watchBoards();
    const id = boardParam();
    if (id) void openBoard(id, { history: "replace" });
    else renderList();
  });
}

async function loadConfig() {
  if (localHost && configIsPlaceholder(firebaseConfig)) {
    return {
      apiKey: "demo-api-key",
      authDomain: "demo-whiteboard.firebaseapp.com",
      projectId: "demo-whiteboard",
      appId: "1:0:web:demo",
    };
  }
  try {
    const res = await fetch("/__/firebase/init.json", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data.apiKey && data.projectId) return data;
    }
  } catch {
    /* opened from a static server */
  }
  if (!configIsPlaceholder(firebaseConfig)) return firebaseConfig;
  return null;
}

function makeDb(app) {
  if (useEmulator) return getFirestore(app);
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    return getFirestore(app);
  }
}

function watchBoards() {
  stopBoards();
  stopBoards = listenBoards(db, user, (next) => {
    boards = next;
    if (!openId) renderList();
  }, (err) => toast(humanError(err)));
}

function teardown() {
  stopBoards();
  stopBoards = () => {};
  closeEditor();
  boards = [];
  openId = null;
}

function closeEditor() {
  stopBoard();
  stopBoard = () => {};
  stopPresence();
  stopPresence = () => {};
  clearTimeout(presenceTimer);
  if (db && user && openId) void clearPresence(db, user, openId).catch(() => {});
  people = [];
  editor?.destroy();
  editor = null;
  scene?.destroy();
  scene = null;
  openId = null;
  currentBoard = null;
}

async function signIn() {
  if (useEmulator) {
    const email = new URLSearchParams(location.search).get("as") || "reviewer@example.com";
    try {
      await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
        sub: email,
        email,
        email_verified: true,
      })));
      return;
    } catch (err) {
      toast(humanError(err));
      return;
    }
  }
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/cancelled-popup-request") {
      try {
        await signInWithRedirect(auth, provider);
      } catch (redirectErr) {
        toast(humanError(redirectErr));
      }
      return;
    }
    toast(humanError(err));
  }
}

function boardParam() {
  return new URLSearchParams(location.search).get("board");
}

function setBoardUrl(id, historyMode) {
  const url = id ? `/?board=${encodeURIComponent(id)}` : "/";
  if (historyMode === "replace") history.replaceState({ board: id }, "", url);
  else if (historyMode === "push" && boardParam() !== id) history.pushState({ board: id }, "", url);
}

window.addEventListener("popstate", () => {
  if (!user) return;
  const id = boardParam();
  if (id) void openBoard(id, { history: "none" });
  else {
    closeEditor();
    renderList();
  }
});

async function openBoard(id, { history: historyMode } = { history: "push" }) {
  openId = id;
  let board;
  try {
    board = await getBoard(db, id);
  } catch (err) {
    openId = null;
    toast(humanError(err));
    renderList();
    return;
  }
  if (!board) {
    toast("That board was not found.");
    closeEditor();
    setBoardUrl(null, "replace");
    renderList();
    return;
  }
  const email = user.email.toLowerCase();
  const member = board.accessUids?.includes(user.uid);
  const invited = board.inviteEmails?.includes(email);
  if (!member && !invited && !board.linkSharing) {
    openId = null;
    toast("You do not have access to this board.");
    renderList();
    return;
  }
  if (!member && (board.linkSharing || invited)) {
    try {
      await joinBoard(db, user, id);
    } catch (err) {
      openId = null;
      toast(humanError(err));
      renderList();
      return;
    }
  }
  closeEditor();
  openId = id;
  setBoardUrl(id, historyMode);
  scene = openScene(db, user, id, (err) => toast(humanError(err)));
  renderEditor();
  editor = createBoardController({
    document,
    parent: document.querySelector("#stage"),
    store: scene,
    onError: (err) => toast(humanError(err)),
    onCursor: (cursor) => {
      clearTimeout(presenceTimer);
      presenceTimer = setTimeout(() => {
        if (openId) void writePresence(db, user, openId, cursor).catch(() => {});
      }, 60);
    },
    confirm: (message) => ask({ title: "Confirm", body: message, confirmLabel: "Clear", danger: true }),
  });
  stopPresence = listenPresence(db, id, (next) => {
    people = next;
    editor?.setCursors(next.filter((person) => person.uid !== user.uid));
    const slot = document.querySelector("#presence");
    if (slot) slot.textContent = next.length ? `${next.length} online` : "";
  }, () => {});
  stopBoard = listenBoard(db, id, (next) => {
    currentBoard = next;
    renderTop();
    if (!next && openId === id) {
      toast("This board was deleted.");
      closeEditor();
      setBoardUrl(null, "replace");
      renderList();
    }
  }, (err) => toast(humanError(err)));
}

function renderShell(message) {
  root.innerHTML = "";
  const desk = el("div", "desk");
  desk.append(topbar());
  const stage = el("div", "stage");
  stage.id = "stage";
  if (message) stage.append(el("p", "center-note", message));
  const toastEl = el("div", "toast");
  toastEl.id = "toast";
  toastEl.hidden = true;
  const modal = document.createElement("dialog");
  modal.id = "modal";
  modal.className = "modal";
  desk.append(stage, toastEl, modal);
  root.append(desk);
  renderTop();
}

function topbar() {
  const bar = el("header", "topbar");
  bar.id = "topbar";
  return bar;
}

function renderTop() {
  const bar = document.querySelector("#topbar");
  if (!bar) return;
  bar.innerHTML = "";
  const brand = el("button", "brand", "Whiteboard");
  brand.type = "button";
  brand.addEventListener("click", () => {
    if (!user) return;
    closeEditor();
    setBoardUrl(null, "push");
    renderList();
  });
  bar.append(brand);
  const titleSlot = el("div", "title-slot");
  titleSlot.id = "title-slot";
  const actions = el("div", "top-actions");
  actions.id = "top-actions";
  bar.append(titleSlot, actions);

  if (!user) return;
  if (currentBoard && openId) {
    if (currentBoard.ownerId === user.uid) {
      const input = document.createElement("input");
      input.className = "title-input";
      input.value = currentBoard.title || "";
      input.maxLength = 80;
      input.setAttribute("aria-label", "Board name");
      input.addEventListener("change", () => {
        const title = input.value.trim();
        if (!title) {
          input.value = currentBoard.title || "";
          return;
        }
        renameBoard(db, openId, title).catch((err) => toast(humanError(err)));
      });
      titleSlot.append(input);
    } else {
      titleSlot.append(el("div", "title-read", currentBoard.title || "Board"));
    }
    const share = el("button", "btn", "Share");
    share.type = "button";
    share.addEventListener("click", () => openShare());
    actions.append(share);
  }
  const who = el("div", "who");
  if (user.photoURL) {
    const img = document.createElement("img");
    img.src = user.photoURL;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    who.append(img);
  }
  who.append(el("span", null, user.displayName || user.email));
  const presence = el("span", "presence", people.length ? `${people.length} online` : "");
  presence.id = "presence";
  actions.append(presence);
  const out = el("button", "btn btn-quiet", "Sign out");
  out.type = "button";
  out.addEventListener("click", () => signOut(auth));
  actions.append(who, out);
}

function renderLogin() {
  renderShell();
  const stage = document.querySelector("#stage");
  const card = el("section", "gate");
  card.append(el("h1", null, "Whiteboard"));
  card.append(el("p", null, "A whiteboard and mind map on one infinite board. Sign in with Google and start an empty board. A shared board is edited together."));
  if (useEmulator) card.append(el("p", null, "This address uses the local Firebase emulators. Sign-in is a demo account for that emulator."));
  const button = el("button", "btn btn-primary", "Sign in with Google");
  button.type = "button";
  button.addEventListener("click", () => void signIn());
  card.append(button);
  stage.append(card);
}

function renderSetup() {
  renderShell();
  const stage = document.querySelector("#stage");
  const card = el("section", "gate");
  card.append(el("h1", null, "Connect a Firebase project"));
  card.append(el("p", null, "Each person signs in with their own Google account and starts an empty board. This app does not ship a Firebase project or any existing boards."));
  const list = el("ul", "setup-list");
  [
    "Create a Firebase project you control. Turn on Google sign-in and Cloud Firestore.",
    "Paste that project's web config into public/js/firebase-config.js. The file in git stays empty placeholders.",
    "Add this site to Authentication authorized domains, then serve the public folder or deploy hosting yourself.",
    "On localhost, empty placeholders use the Firebase emulators and a demo sign-in instead.",
  ].forEach((line) => list.append(el("li", null, line)));
  card.append(list);
  stage.append(card);
}

function renderMessage(text) {
  renderShell();
  document.querySelector("#stage").append(el("p", "center-note", text));
  renderTop();
}

function renderList() {
  if (openId) return;
  const stage = document.querySelector("#stage");
  if (!stage) return;
  stage.innerHTML = "";
  const page = el("section", "list-page");
  const head = el("div", "list-head");
  head.append(el("div", null, ""));
  const intro = el("div", "list-copy");
  intro.append(el("h1", null, "Your boards"));
  intro.append(el("p", null, "A new board is private. Turn on link sharing or invite a Google account to edit together."));
  const create = el("button", "btn btn-primary", "New board");
  create.type = "button";
  create.addEventListener("click", () => void makeBoard());
  head.append(intro, create);
  page.append(head);

  const own = boards.filter((board) => board.ownerId === user.uid);
  const shared = boards.filter((board) => board.ownerId !== user.uid);
  page.append(section("Boards you own", own, true));
  page.append(section("Shared with you", shared, false));
  stage.append(page);
  renderTop();
}

function section(title, list, owned) {
  const wrap = el("section", "board-section");
  wrap.append(el("h2", null, title));
  if (!list.length) {
    wrap.append(el("p", "empty", owned ? "You have not created a board yet." : "No one has shared a board with you."));
    return wrap;
  }
  const grid = el("div", "cards");
  for (const board of list) grid.append(card(board));
  wrap.append(grid);
  return wrap;
}

function card(board) {
  const node = el("article", "card");
  node.append(el("h3", null, board.title || "Untitled board"));
  const meta = el("div", "meta");
  meta.append(el("span", "pill", board.linkSharing ? "Link on" : "Private"));
  meta.append(el("span", null, board.ownerId === user.uid ? "Owner" : "Shared"));
  node.append(meta);
  const row = el("div", "card-actions");
  const open = el("button", "btn btn-primary", "Open");
  open.type = "button";
  open.addEventListener("click", () => void openBoard(board.id));
  row.append(open);
  if (board.ownerId === user.uid) {
    const rename = el("button", "btn", "Rename");
    rename.type = "button";
    rename.addEventListener("click", () => void renameFromList(board));
    const remove = el("button", "btn btn-danger", "Delete");
    remove.type = "button";
    remove.addEventListener("click", () => void removeBoard(board));
    row.append(rename, remove);
  }
  node.append(row);
  return node;
}

async function makeBoard() {
  const title = await ask({
    title: "New board",
    body: "Name the board. It starts empty and only you can open it.",
    fields: [{ name: "title", label: "Name", value: "New board" }],
    confirmLabel: "Create",
  });
  if (!title) return;
  try {
    const id = await createBoard(db, user, title.title);
    await openBoard(id);
  } catch (err) {
    toast(humanError(err));
  }
}

async function renameFromList(board) {
  const result = await ask({
    title: "Rename",
    fields: [{ name: "title", label: "Name", value: board.title || "" }],
    confirmLabel: "Save",
  });
  if (!result) return;
  const title = result.title.trim();
  if (!title) return;
  try {
    await renameBoard(db, board.id, title);
  } catch (err) {
    toast(humanError(err));
  }
}

async function removeBoard(board) {
  const ok = await ask({
    title: "Delete board",
    body: `Delete “${board.title || "this board"}” and everything on it.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteBoard(db, board.id);
  } catch (err) {
    toast(humanError(err));
  }
}

function openShare() {
  if (!currentBoard) return;
  const board = currentBoard;
  const owner = board.ownerId === user.uid;
  const link = `${location.origin}/?board=${encodeURIComponent(board.id)}`;
  const body = el("div", "share");
  body.append(el("p", null, owner
    ? "Leave it private and only you can open it. Turn on the link or invite a Google account to edit together."
    : "This board is shared. Everyone who has it open sees the same drawings."));

  if (owner) {
    const label = el("label", "check");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!board.linkSharing;
    box.addEventListener("change", () => {
      setLinkSharing(db, board.id, box.checked).catch((err) => toast(humanError(err)));
    });
    label.append(box, document.createTextNode("Anyone with the link can edit"));
    body.append(label);
  } else if (board.linkSharing) {
    body.append(el("p", null, "The link is on."));
  }

  const linkRow = el("div", "link-row");
  const input = document.createElement("input");
  input.readOnly = true;
  input.value = link;
  const copy = el("button", "btn", "Copy link");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast("Link copied.");
    } catch {
      input.select();
      toast("Copy the link from the field.");
    }
  });
  linkRow.append(input, copy);
  body.append(linkRow);

  const people = el("ul", "people");
  people.append(personLine(board.ownerEmail || "Owner", "Owner", null));
  const editors = board.editorEmails || {};
  for (const [uid, email] of Object.entries(editors)) {
    if (uid === board.ownerId) continue;
    people.append(personLine(email || uid, "Editor", owner ? () => {
      removeMember(db, board.id, uid).catch((err) => toast(humanError(err)));
    } : null));
  }
  for (const email of board.inviteEmails || []) {
    const already = Object.values(editors).includes(email);
    if (already) continue;
    people.append(personLine(email, "Invited", owner ? () => {
      revokeInvite(db, board.id, email).catch((err) => toast(humanError(err)));
    } : null));
  }
  body.append(people);

  if (owner) {
    const form = el("form", "invite-form");
    const email = document.createElement("input");
    email.type = "email";
    email.required = true;
    email.placeholder = "name@example.com";
    email.setAttribute("aria-label", "Google account to invite");
    const submit = el("button", "btn btn-primary", "Invite");
    submit.type = "submit";
    form.append(email, submit);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const value = email.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        toast("Check the email address.");
        return;
      }
      inviteEmail(db, board.id, value).then(() => {
        email.value = "";
        toast("Invited. That Google account will see the board after signing in.");
      }).catch((err) => toast(humanError(err)));
    });
    body.append(form);
  }

  void ask({ title: "Share", node: body, confirmLabel: "Close", hideCancel: true });
}

function personLine(email, role, onRemove) {
  const li = el("li", "person");
  li.append(el("span", null, email));
  li.append(el("span", "pill", role));
  if (onRemove) {
    const button = el("button", "btn btn-quiet", "Remove");
    button.type = "button";
    button.addEventListener("click", onRemove);
    li.append(button);
  }
  return li;
}

function renderEditor() {
  const stage = document.querySelector("#stage");
  stage.innerHTML = "";
  renderTop();
}

function ask({ title, body, fields = [], confirmLabel = "OK", danger = false, node = null, hideCancel = false }) {
  const modal = document.querySelector("#modal");
  modal.innerHTML = "";
  const wrap = el("div", "modal-body");
  wrap.append(el("h2", null, title));
  if (body) wrap.append(el("p", null, body));
  if (node) wrap.append(node);
  const inputs = {};
  for (const field of fields) {
    const label = el("label", "field", field.label);
    const input = document.createElement("input");
    input.name = field.name;
    input.value = field.value || "";
    input.maxLength = 80;
    label.append(input);
    wrap.append(label);
    inputs[field.name] = input;
  }
  const row = el("div", "modal-actions");
  if (!hideCancel) {
    const cancel = el("button", "btn", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => modal.close("cancel"));
    row.append(cancel);
  }
  const ok = el("button", danger ? "btn btn-danger" : "btn btn-primary", confirmLabel);
  ok.type = "button";
  ok.addEventListener("click", () => {
    for (const input of Object.values(inputs)) {
      if (!input.value.trim()) {
        input.focus();
        return;
      }
    }
    modal.close("ok");
  });
  row.append(ok);
  wrap.append(row);
  modal.append(wrap);
  return new Promise((resolve) => {
    const finish = () => {
      modal.removeEventListener("close", finish);
      if (modal.returnValue !== "ok") {
        resolve(null);
        return;
      }
      if (!fields.length) {
        resolve(true);
        return;
      }
      const values = {};
      for (const [name, input] of Object.entries(inputs)) values[name] = input.value;
      resolve(values);
    };
    modal.addEventListener("close", finish);
    modal.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      modal.close("cancel");
    }, { once: true });
    modal.showModal();
    const first = wrap.querySelector("input");
    if (first) first.focus();
  });
}

let toastTimer = 0;
function toast(message) {
  const node = document.querySelector("#toast");
  if (!node || !message) return;
  node.hidden = false;
  node.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4200);
}

function humanError(err) {
  const code = String(err?.code || "");
  if (code.includes("unauthorized-domain")) return "Add this address to the Firebase authorized domains.";
  if (code.includes("popup-closed")) return "The sign-in window was closed.";
  if (code.includes("operation-not-allowed")) return "Turn on Google sign-in in your Firebase project.";
  if (code.includes("permission-denied")) return "You cannot open or change this board.";
  if (code.includes("failed-precondition")) return "Firestore needs the index linked in the error.";
  if (err?.message && !code) return err.message;
  return "That request did not go through.";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
