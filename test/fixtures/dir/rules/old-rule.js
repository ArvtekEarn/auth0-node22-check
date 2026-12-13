function (user, context, callback) {
  const ManagementClient = require('auth0@2.42.0').ManagementClient;
  const request = require('request@2.88.2');
  const knex = require('knex@2.5.1');
  const graph = require('@microsoft/microsoft-graph-client');
  const _ = require('lodash');
  const key = configuration.KEY || @@ENV@@;
  callback(null, user, context);
}
