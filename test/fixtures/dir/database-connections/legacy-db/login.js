function login(email, password, callback) {
  const mysql = require('mysql@2.18.1');
  const bcrypt = require('bcrypt@3.0.6');
  const tmp = require('tmp');
  callback(null, { email });
}
