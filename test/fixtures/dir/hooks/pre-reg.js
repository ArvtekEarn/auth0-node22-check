module.exports = function (user, context, cb) {
  var response = {};
  response.user = user;
  cb(null, response);
};
