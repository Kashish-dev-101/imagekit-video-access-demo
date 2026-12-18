// Netlify adapter: runs the same Express app (server/index.js) as a Netlify Function.
// Only Netlify uses this file. Locally and on any other Node host, `npm start` runs the app directly.
const serverless = require("serverless-http");
const app = require("../../server/index.js");

exports.handler = serverless(app, {
  request(req) {
    // netlify.toml rewrites /api/* to this function. The path can arrive with the function prefix;
    // strip it so Express sees the usual /api/... routes.
    req.url = req.url.replace(/^\/\.netlify\/functions\/api/, "") || "/";
    // serverless-http passes the body as a Buffer, which Express 5's json parser then skips. Parse it here.
    if (Buffer.isBuffer(req.body) && /json/.test(req.headers["content-type"] || "")) {
      try {
        req.body = req.body.length ? JSON.parse(req.body.toString("utf8")) : {};
      } catch {
        req.body = {};
      }
    }
  },
});
