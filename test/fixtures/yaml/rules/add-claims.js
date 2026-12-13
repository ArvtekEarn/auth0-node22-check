async function addClaims(user, context, callback) {
  const jwt = require('jsonwebtoken@9.0.0');
  context.idToken['https://x/env'] = "@@ENV@@";
  return callback(null, user, context);
}
