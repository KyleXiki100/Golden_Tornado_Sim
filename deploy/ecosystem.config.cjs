const path = require("path");

const root = path.resolve(__dirname, "..");
const webHost = process.env.GT_WEB_HOST || "127.0.0.1";
const webPort = process.env.GT_WEB_PORT || "7654";

module.exports = {
  apps: [
    {
      name: process.env.GT_PM2_NAME || "golden-tornado",
      cwd: root,
      script: path.join(root, ".venv", "bin", "gunicorn"),
      args: [
        "--workers", "1",
        "--worker-class", "gthread",
        "--threads", "16",
        "--bind", `${webHost}:${webPort}`,
        "--timeout", "0",
        "--access-logfile", "-",
        "--error-logfile", "-",
        "wsgi:app",
      ],
      interpreter: "none",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      kill_timeout: 10000,
      env: {
        PYTHONUNBUFFERED: "1",
      },
    },
  ],
};
