# Video on ImageKit: upload, access-checked playback and the ImageKit player

A small working demo of video in an intranet: people post videos to a feed or to a private site, and only members of a private site can play its videos. It shows which parts live in your app and which parts ImageKit handles.

- **Upload** goes straight from the browser to ImageKit. Your backend only signs a short-lived upload token and decides the folder and whether the file is private.
- **Playback** uses the [ImageKit video player](https://imagekit.io/docs/video-player/overview). Every file the player loads (video, poster, seek thumbnails, captions, chapters) goes through a `signerFn` that asks your backend for a signed URL. The backend checks the signed-in user and either signs the URL or refuses.
- **Thumbnails** are there as soon as a video is uploaded (ImageKit's first frame). People who can edit the video can pick another frame or upload their own image, and choose a tile shape for carousels and small cards.
- **Player features** such as AI captions and translations, AI chapters, playback speed, keyboard shortcuts, logo and skin are set when the app starts the player, so each customer or page can have its own set.

The users, sites and login are stand-ins: a dropdown sets a cookie with a demo user id. Replace them with your own session and membership checks.

## How a private video plays

```
1. A signed-in user opens a page with a private video
2. The player needs a file and calls signerFn(url)
3. signerFn POSTs the URL to your backend (/api/sign); the browser sends the session cookie
4. The backend finds the user and checks membership of the site the file belongs to
5a. Member: the backend signs the URL with the ImageKit private key (valid for a few minutes)
    and the player loads it from ImageKit
5b. Not a member: the backend returns 403 and the page shows "You don't have access"
```

Private files return 403 from ImageKit without a valid signature, so a copied link stops working when it expires.

## Run it

Requires Node.js 20 or later and an ImageKit account.

```bash
npm install
cp .env.example .env    # then add your ImageKit keys and URL endpoint
npm run dev             # http://localhost:3000
```

In the ImageKit Media Library, create `<DEMO_ROOT_FOLDER>/public` and `<DEMO_ROOT_FOLDER>/site-a`. Upload videos through the demo page, or put files in those folders directly. Files posted to the private site are uploaded as private files.

Create one custom metadata field named `thumbnail` (type Textarea) in the ImageKit dashboard, or with the [Custom Metadata Fields API](https://imagekit.io/docs/api-reference/digital-asset-management-dam/custom-metadata-fields/create-new-field). The chosen thumbnail of each video is saved there. Use another name by setting `THUMBNAIL_FIELD`.

### Settings (`.env`)

| Variable | What it does |
|---|---|
| `IMAGEKIT_PUBLIC_KEY`, `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT` | Your ImageKit account (required) |
| `DEMO_ROOT_FOLDER` | Media Library folder that holds `public/` and `site-a/` |
| `SIGNED_URL_TTL_SECONDS` | Default lifetime of a signed playback link (30–3600) |
| `ACCESS_CODE` | Optional. When set, visitors enter this code before they can use the demo. Set it whenever the demo is reachable by others |
| `MAX_UPLOAD_MB` | Largest video upload allowed (default 100). ImageKit enforces it through the upload token |
| `THUMBNAIL_FIELD` | Custom metadata field for thumbnail choices (default `thumbnail`) |
| `PORT` | Local port (default 3000) |

## Host it

The app is a plain Node.js server, so any Node host runs it with `npm start` and the variables above.

**Netlify:** the repo includes `netlify.toml` and `netlify/functions/api.js`, which run the same Express app as a Netlify Function and serve `public/` as the site. Connect the repo (or run `netlify deploy`), and add the variables under Site configuration → Environment variables. Set `ACCESS_CODE` before sharing the link.

## Try it

1. Signed in as **Priya** (member of the Sales Kick-off site), post a video with speech to the home feed and play it. Captions and chapters are generated on the first play.
2. In **Player features**, pick a viewer's language: that translation is switched on by default.
3. Open **Sales Kick-off** and post a video. It is stored as a private file and plays for Priya.
4. Switch to **Alex** (not a member). The backend refuses to sign and the player shows "You don't have access".
5. As Priya, click **Edit thumbnail** on the Sales Kick-off video. Pick a frame or upload an image, choose a tile shape and save. The player poster and the tile next to the post change. Alex gets no Edit button, and the private thumbnail image is refused to him like the video.
6. Turn on **Technical** in the right panel to see every signing request and signed URL.
7. Set the signed link lifetime to 1 minute, copy the last signed link, and open it after it expires: ImageKit refuses it.

## Files

| File | What it is |
|---|---|
| `server/index.js` | The backend: demo login, upload token, URL signing with the membership check, video list |
| `public/app.js` | The front end: upload, player setup, `signerFn`, player features |
| `public/index.html`, `public/style.css` | The page |
| `netlify.toml`, `netlify/functions/api.js` | Netlify hosting only: runs the same app as a Netlify Function |

## Notes

- The ImageKit video player is in beta (this demo uses `@imagekit/video-player@1.0.0-beta.9`).
- `/api/sign` strips any existing `ik-t` / `ik-s` before signing: the player builds poster and seek-thumbnail URLs from the already-signed video URL.
- Signing happens on your server with your private key and does not call ImageKit. A new signature does not reprocess the video: processing is charged once per file and transformation, and repeat views count only towards bandwidth.
- Thumbnails: `<video URL>/ik-thumbnail.jpg` is the first frame and `?tr=so-<seconds>` picks another. Thumbnails accept `w`, `h`, `ar`, `c`, `cm` and `fo` with a fixed position (center, top, …). Smart crop (`fo-auto`) works only on images, so it is used for uploaded thumbnails. Each new thumbnail is 2 VPUs once, then cached. Uploaded images go to the video's `thumbnails/` folder with the same privacy, and the upload is limited to images (`checks: "file.mime" : "image"`, which ImageKit reads from the file's contents). The chosen thumbnail is saved on the video as JSON in the `thumbnail` custom metadata field, which stands in for your own video table.
- AI captions cost extension units: 2 per minute of video, plus 2 per minute for each translation language, charged once per video.
