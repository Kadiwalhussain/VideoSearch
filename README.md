# VideoSearch Studio

VideoSearch helps people find and revisit moments in YouTube videos. The Chrome extension searches available captions and saves timestamped notes and frame captures; Studio organizes synced videos, notes, screenshots, playlists, and study materials.

## Project structure

- `src/` — Chrome extension and YouTube interface.
- `webapp/` — React Studio, served under `/app/`.
- `server/` — Express vault API and MongoDB persistence.
- `website/` — static product website.
- `docs/` — additional setup and operational documentation. Some older documents may describe native mobile plans; native app development is currently out of scope.

## Requirements

Node.js 20 or later, npm, Chrome, and MongoDB (local or a configured MongoDB URI). Caption features require captions on the selected video. Optional AI features require a configured provider.

## Local setup

```bash
npm install
npm install --prefix server
npm install --prefix webapp
cp server/.env.example server/.env
```

Configure `MONGODB_URI` and a strong `JWT_SECRET` in `server/.env`. Never commit `.env` files or real credentials. Start MongoDB, then run in separate terminals:

```bash
npm run start --prefix server
npm run dev --prefix webapp
```

Open [Studio](http://127.0.0.1:5173/app/) and check [vault health](http://127.0.0.1:8787/health). The health response should report MongoDB as connected. To serve the built Studio from the vault, run `npm run build --prefix webapp` and open `http://127.0.0.1:8787/app/`.

## Chrome extension

```bash
npm run build
```

Open `chrome://extensions`, turn on Developer mode, select **Load unpacked**, and choose this project's `dist/` folder. After rebuilding, reload the extension and refresh YouTube. Open a captioned YouTube video and select VideoSearch. In the panel, **More → How to use** contains the interactive feature guide.

## Using the product

1. Sign in to the same account in the extension and Studio to sync your vault.
2. Use Search to find spoken moments, Topics to browse sections, or Live to follow the transcript. Availability depends on the video's captions.
3. Use Mark to save a timestamp and optional note; use Shot to capture a frame. Review them in the panel and the collection below the video. Local-only data can be lost if browser data is cleared or the extension is removed.
4. Use Save, Watch later, or Playlist to organize videos. Studio provides a library, notes, screenshots, schedules, and flashcard reviews.
5. Open a video in Studio to review its saved material and add personal study links. Shared conversation links can be accessible to anyone with the link.
6. AI chat and answers require an available configured provider; check their timestamps and provider privacy terms.

Full transcript search across the synced vault, anonymous YouTube URL demo, and generated quizzes are not yet implemented. Transcript indexing is local to the extension device.

## Verification

```bash
npm run build && npm test
npm run build --prefix webapp && npm test --prefix webapp
npm test --prefix server
npm run test:e2e
```

The browser end-to-end suite needs a compatible Playwright browser and the services or fixtures described in `TESTING.md`. See [Security and deployment notes](docs/SECURITY_AND_OPERATIONS.md) before exposing the vault publicly.
