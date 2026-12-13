// use npm
const fs = require('fs');
const { writeFileSync } = require('node:fs');
const crypto = require('crypto');
const util = require('util');
let lastUser = null;
let counter = 0;
const cache = new Map();

exports.onExecutePostLogin = async (event, api) => {
  lastUser = event.user.user_id;
  counter++;
  fs.appendFileSync('/tmp/log.txt', lastUser);
  writeFileSync('/tmp/x', 'y');
  await fs.promises.writeFile('/tmp/z', 'q');
  const c = crypto.createCipher('aes192', 'pw');
  if (util.isArray(event.user.roles)) api.idToken.setCustomClaim('r', new Buffer('x'));
  cache.set('k', 1);
};
