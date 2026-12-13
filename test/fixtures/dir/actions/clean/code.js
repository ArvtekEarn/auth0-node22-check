const cache = new Map();
let client;
function getClient() { if (!client) { client = { ok: true }; } return client; }
exports.onExecutePostLogin = async (event, api) => {
  let lastUser = event.user.user_id;
  lastUser = lastUser + '!';
  const fs = require('fs');
  const s = fs.readFileSync('/etc/hostname', 'utf8');
  api.idToken.setCustomClaim('u', lastUser + s + getClient().ok);
};
