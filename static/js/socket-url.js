"use strict";

module.exports = function parseSocketUrl(value) {
  const url = new URL(value);
  return {
    source: value,
    protocol: url.protocol.slice(0, -1),
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port,
    path: url.pathname,
    query: url.search.slice(1),
    anchor: url.hash.slice(1),
    ipv6uri: url.hostname.startsWith("["),
  };
};
