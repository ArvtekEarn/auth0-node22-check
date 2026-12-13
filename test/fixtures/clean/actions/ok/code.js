exports.onExecutePostLogin = async (event, api) => {
  if (event.user.email_verified) api.idToken.setCustomClaim('https://example.com/verified', true);
};
