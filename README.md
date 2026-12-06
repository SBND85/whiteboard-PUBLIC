# Whiteboard

화이트보드와 마인드맵을 한 화면에서 씁니다.

A whiteboard and mind map in the browser. Sign in with your own Google account and start an empty board. Nothing in this repository is a saved board: a new account sees an empty list, and **New board** creates a blank one.

Draw with pen, felt tip, highlighter, and marker. Place text, stickies, images, frames, and shapes. Connect objects, or build a mind map with child, sibling, and parent nodes. Undo, zoom, and export PNG or PDF. A shared board updates for everyone who has it open. Pan and zoom stay on your screen.

## Run it locally

Module paths start at the site root, so serve `public/` instead of opening the HTML file directly. On localhost, empty Firebase placeholders use the local emulators and a demo sign-in.

```bash
npm install
npx -y firebase-tools@latest emulators:start --only auth,firestore --project demo-whiteboard
```

In another terminal:

```bash
cd public
python3 -m http.server 5173
```

Open http://localhost:5173 and choose **Sign in with Google**. The emulator accepts a demo account (`reviewer@example.com`, or `?as=you@example.com`). Create a board. It starts with no drawings.

## Use your own Google account

Create a Firebase project you control. This repo does not include a hosted project.

1. Enable Authentication → Google, and create a Cloud Firestore database.
2. Register a web app and paste its config into `public/js/firebase-config.js`, replacing the empty strings. Do not commit real keys if you publish this repo.
3. Add `localhost` (no port) and your hosting domain under Authentication → Settings → Authorized domains.
4. Serve `public/` again. With `apiKey`, `appId`, and `projectId` filled in, localhost uses that project instead of the emulators.
5. Optional: `npx -y firebase-tools@latest deploy --only auth,firestore,hosting --project YOUR_PROJECT_ID` after `firebase use YOUR_PROJECT_ID`. Hosting can also read `/__/firebase/init.json` and ignore the placeholder file.

A Google account that has never opened the app gets an empty board list. Boards live in the Firebase project you configured, not in this git history.

## Tools

| Tool | What it does |
| --- | --- |
| Select | Select, move, resize, snap, align, and restack. |
| Hand | Pan. Scroll or pinch to zoom. |
| Pen, felt, marker | Steady strokes. Pick color, width, and opacity. |
| Highlighter | A wide translucent stroke that leaves text readable. |
| Eraser | Cuts pen strokes. Stickies and shapes stay. |
| Laser | A pointer that is not saved. Other people on the board can see it. |
| Text, sticky, image, frame | Place and edit. Dragging a sticky brings it forward. |
| Rectangle, ellipse, line, arrow | Drag to draw. |
| Connect | Straight or elbow links that follow both objects. Double-click to label. |
| Mind map | Child, sibling, and parent nodes, drag to reparent, fold, and tidy. |
| Undo, redo, PNG, PDF | Step through edits or download the board. |

## Sharing

New boards are private. The owner can rename or delete them, turn on link sharing, or invite a Google account email. Someone who is signed in with that account sees the board in **Shared with you**.

## Tests

```bash
npm test
npm run test:rules
```

`test:rules` starts the Firestore emulator. Rules cover private boards, link sharing, and email invites. Tests use `@example.com` accounts only.
