import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import {decodeHTMLStrict} from '../dist/commonmark.js';

const require = createRequire(createRequire(import.meta.url).resolve('commonmark'));
const original = require('entities').decodeHTMLStrict;
const map = require('entities/lib/maps/entities.json');

test('the compact entity decoder matches entities for every name and numeric form', () => {
  const inputs = Object.keys(map).map(name => '&' + name + ';');
  assert(inputs.length > 2000);
  inputs.push('&nope;', '&Amp;', '&constructor;', '&toString;', '&__proto__;', '&ampx;', '&notit;');
  for (let code = 0; code < 0x200; code++) inputs.push('&#' + code + ';', '&#x' + code.toString(16) + ';', '&#X' + code.toString(16) + ';');
  for (const code of [0xd7ff, 0xd800, 0xdfff, 0xe000, 0xffff, 0x10000, 0x10ffff, 0x110000, 9999999]) inputs.push('&#' + code + ';');
  for (const input of inputs) assert.equal(decodeHTMLStrict(input), original(input), input);
});
