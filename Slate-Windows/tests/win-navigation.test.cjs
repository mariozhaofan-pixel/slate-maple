'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {neighboring}=require('../tools/win-navigation.cjs');
test('arrow navigation respects the current filtered order and stops at either end',()=>{
  const list=['c','a','m','b','x'].map(id=>({id}));
  assert.equal(neighboring(list,'c',1).id,'a');
  assert.equal(neighboring(list,'c',4).id,'x');
  assert.equal(neighboring(list,'m',-1).id,'a');
  assert.equal(neighboring(list,'c',-1),null);
  assert.equal(neighboring(list,'x',1),null);
  assert.equal(neighboring(list,'not-visible',1),null);
  assert.equal(neighboring([],'c',1),null);
});
