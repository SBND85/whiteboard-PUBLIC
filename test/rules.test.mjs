import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const hostPort = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const [host, portText] = hostPort.split(":");

const testEnv = await initializeTestEnvironment({
  projectId: "demo-whiteboard",
  firestore: {
    rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    host,
    port: Number(portText),
  },
});

function board(uid, email, extra = {}) {
  return {
    title: "Test board",
    ownerId: uid,
    ownerEmail: email,
    linkSharing: false,
    accessUids: [uid],
    inviteEmails: [],
    editorEmails: {},
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...extra,
  };
}

function db(uid, email) {
  return testEnv.authenticatedContext(uid, { email }).firestore();
}

test.after(async () => {
  await testEnv.cleanup();
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
});

test("the owner creates a private board that others cannot read", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await assertSucceeds(setDoc(ref, board("alice", "alice@example.com")));
  const listed = await getDocs(query(collection(alice, "boards"), where("accessUids", "array-contains", "alice")));
  assert.equal(listed.size, 1);
  const bob = db("bob", "bob@example.com");
  await assertFails(getDoc(doc(bob, "boards", ref.id)));
  await assertFails(setDoc(doc(collection(bob, "boards")), board("alice", "alice@example.com")));
});

test("a shared link lets a signed-in person read, edit, and join only as themselves", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await setDoc(ref, board("alice", "alice@example.com"));
  await assertSucceeds(updateDoc(ref, { linkSharing: true, updatedAt: serverTimestamp() }));
  const bob = db("bob", "bob@example.com");
  const shared = doc(bob, "boards", ref.id);
  await assertSucceeds(getDoc(shared));
  await assertSucceeds(setDoc(doc(bob, "boards", ref.id, "items", "pen"), {
    type: "stroke",
    points: [{ x: 0, y: 0 }, { x: 10, y: 4 }],
    color: "#111",
    size: 4,
    z: 1,
  }));
  await assertFails(updateDoc(shared, { title: "Taken", updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(shared, {
    accessUids: arrayUnion("bob"),
    "editorEmails.bob": "bob@example.com",
    updatedAt: serverTimestamp(),
  }));
  const mine = await getDocs(query(collection(bob, "boards"), where("accessUids", "array-contains", "bob")));
  assert.equal(mine.size, 1);
});

test("only an invited Google account can join a private board", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await setDoc(ref, board("alice", "alice@example.com"));
  await updateDoc(ref, { inviteEmails: ["bob@example.com"], updatedAt: serverTimestamp() });
  const bob = db("bob", "Bob@Example.com");
  await assertSucceeds(getDoc(doc(bob, "boards", ref.id)));
  const invited = await getDocs(query(collection(bob, "boards"), where("inviteEmails", "array-contains", "bob@example.com")));
  assert.equal(invited.size, 1);
  await assertSucceeds(updateDoc(doc(bob, "boards", ref.id), {
    accessUids: arrayUnion("bob"),
    "editorEmails.bob": "bob@example.com",
    updatedAt: serverTimestamp(),
  }));
  const cara = db("cara", "cara@example.com");
  await assertFails(getDoc(doc(cara, "boards", ref.id)));
  await assertFails(updateDoc(doc(cara, "boards", ref.id), {
    accessUids: arrayUnion("cara"),
    "editorEmails.cara": "cara@example.com",
    updatedAt: serverTimestamp(),
  }));
});

test("only the owner deletes a board and an editor can delete a drawing", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await setDoc(ref, board("alice", "alice@example.com"));
  await updateDoc(ref, { linkSharing: true, updatedAt: serverTimestamp() });
  const bob = db("bob", "bob@example.com");
  const item = doc(bob, "boards", ref.id, "items", "note");
  await assertSucceeds(setDoc(item, { type: "sticky", x: 1, y: 2, w: 80, h: 60, text: "Note", z: 1 }));
  await assertSucceeds(deleteDoc(item));
  await assertFails(deleteDoc(doc(bob, "boards", ref.id)));
  await assertSucceeds(deleteDoc(doc(alice, "boards", ref.id)));
});

test("frames and presence are limited to people who can edit", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await setDoc(ref, board("alice", "alice@example.com"));
  await updateDoc(ref, { linkSharing: true, updatedAt: serverTimestamp() });
  await assertSucceeds(setDoc(doc(alice, "boards", ref.id, "items", "frame"), {
    type: "frame", x: 0, y: 0, w: 200, h: 120, text: "Frame", z: 1,
  }));
  await assertSucceeds(setDoc(doc(alice, "boards", ref.id, "presence", "alice"), {
    uid: "alice", name: "Ada", color: "#d4523e", x: 1, y: 2, laser: false, points: [],
  }));
  const bob = db("bob", "bob@example.com");
  await assertSucceeds(setDoc(doc(bob, "boards", ref.id, "presence", "bob"), {
    uid: "bob", name: "Sam", color: "#1f4b99", x: 4, y: 5, laser: true, points: [{ x: 4, y: 5 }],
  }));
  await assertFails(setDoc(doc(bob, "boards", ref.id, "presence", "alice"), {
    uid: "alice", name: "Taken", color: "#111111", x: 0, y: 0, laser: false, points: [],
  }));
});

test("oversized image data is rejected", async () => {
  const alice = db("alice", "alice@example.com");
  const ref = doc(collection(alice, "boards"));
  await setDoc(ref, board("alice", "alice@example.com"));
  await assertFails(setDoc(doc(alice, "boards", ref.id, "items", "big"), {
    type: "image",
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    src: "x".repeat(900000),
    z: 1,
  }));
});
