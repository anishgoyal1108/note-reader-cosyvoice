'use strict';

// The one BYOK type that may use plain HTTP, and only to this computer.
const LOCAL_SPEECH_PROVIDER = 'openai-local';
const LOOPBACK_IPV4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isLoopbackAddress(address) {
  return address === '::1' || LOOPBACK_IPV4.test(address);
}

// Expects a hostname already normalized by URL, which rewrites short and numeric IPv4 forms.
function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || isLoopbackAddress(String(hostname).replace(/^\[(.*)\]$/, '$1'));
}

// Socket lookup that refuses any address outside loopback, whatever the hosts file says about localhost.
function loopbackLookup(hostname, options, callback, lookup = require('dns').lookup) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every(item => isLoopbackAddress(item.address))) {
      return callback(Object.assign(new Error('The local speech address does not resolve to this computer.'), { code: 'ENOTLOOPBACK' }));
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

module.exports = { LOCAL_SPEECH_PROVIDER, isLoopbackAddress, isLoopbackHostname, loopbackLookup };
