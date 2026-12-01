/**
 * Metro + polyfills Node.
 *
 * `protodef` (l'interpréteur des schémas Bedrock) importe `protodef-validator`,
 * qui utilise `assert` : module du cœur Node, absent du moteur JavaScript de
 * React Native. On lui donne la version « navigateur » du paquet `assert`.
 */

const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  assert: require.resolve('assert'),
};

module.exports = config;
