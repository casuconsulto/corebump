import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGameKeyHandler,
  gameKeyCapture,
  isTextEntryTarget,
} from '../src/shell.js';

// oz 2027-01-01: arrow keys playing, focus lost, page scrolled.
// fake-dom key events pin the capture decision and handler.
const KEYBOARD = { ArrowUp: 'dpad.up', ArrowDown: 'dpad.down', KeyX: 'button.a', Enter: 'start' };

function fakeEvent(code, target, extra = {}) {
  return {
    code,
    target,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    prevented: 0,
    preventDefault() { this.prevented += 1; },
    ...extra,
  };
}

function handler({ sessionLoaded = true } = {}) {
  const pressed = new Set();
  let presses = 0;
  const keys = createGameKeyHandler({
    getKeyboard: () => KEYBOARD,
    isSessionLoaded: () => sessionLoaded,
    pressed,
    onPress: () => { presses += 1; },
  });
  return { keys, pressed, presses: () => presses };
}

const body = { tagName: 'BODY' };
const button = { tagName: 'BUTTON' };

test('held arrow repeats are captured, never leaked to page scroll', () => {
  const { keys, pressed, presses } = handler();
  const first = fakeEvent('ArrowDown', body);
  assert.equal(keys.keydown(first), true);
  assert.equal(first.prevented, 1);
  assert.deepEqual([...pressed], ['dpad.down']);
  // the regression: auto-repeat used to return before preventDefault
  for (let index = 0; index < 5; index += 1) {
    const repeat = fakeEvent('ArrowDown', body, { repeat: true });
    assert.equal(keys.keydown(repeat), true);
    assert.equal(repeat.prevented, 1, 'every repeat preventDefaulted');
  }
  assert.equal(presses(), 1, 'repeat does not re-press');
  const up = fakeEvent('ArrowDown', body);
  assert.equal(keys.keyup(up), true);
  assert.equal(up.prevented, 1);
  assert.equal(pressed.size, 0);
});

test('capture does not depend on stage focus', () => {
  const { keys, pressed } = handler();
  // focus on a button, on body, nowhere: same capture, and Enter on
  // a focused button goes to the game instead of clicking it.
  for (const target of [button, body, null, undefined]) {
    const event = fakeEvent('Enter', target);
    assert.equal(keys.keydown(event), true);
    assert.equal(event.prevented, 1);
    keys.keyup(fakeEvent('Enter', target));
  }
  assert.equal(pressed.size, 0);
});

test('scroll keys captured while session loaded even when unmapped', () => {
  const { keys, pressed } = handler();
  for (const code of ['ArrowLeft', 'ArrowRight', 'Space']) {
    const event = fakeEvent(code, body);
    assert.equal(keys.keydown(event), true, code);
    assert.equal(event.prevented, 1, code);
  }
  assert.equal(pressed.size, 0, 'unmapped scroll keys inject nothing');
});

test('no session loaded: keys belong to the page', () => {
  const { keys, pressed } = handler({ sessionLoaded: false });
  const event = fakeEvent('ArrowDown', body);
  assert.equal(keys.keydown(event), false);
  assert.equal(event.prevented, 0);
  assert.equal(pressed.size, 0);
});

test('text-entry targets are exempt', () => {
  const targets = [
    { tagName: 'INPUT', type: 'text' },
    { tagName: 'INPUT', type: 'search' },
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'SELECT' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'SPAN', parentElement: { tagName: 'DIV', isContentEditable: true } },
    {
      tagName: 'P',
      getAttribute: () => null,
      parentElement: { tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? '' : null) },
    },
  ];
  for (const target of targets) {
    assert.equal(isTextEntryTarget(target), true, JSON.stringify(target.tagName));
    const { keys, pressed } = handler();
    const event = fakeEvent('ArrowDown', target);
    assert.equal(keys.keydown(event), false);
    assert.equal(event.prevented, 0);
    assert.equal(pressed.size, 0);
  }
});

test('non-text inputs and contenteditable=false are not exempt', () => {
  for (const target of [
    { tagName: 'INPUT', type: 'checkbox' },
    { tagName: 'INPUT', type: 'file' },
    { tagName: 'DIV', getAttribute: () => 'false' },
  ]) {
    assert.equal(isTextEntryTarget(target), false);
    assert.equal(gameKeyCapture({
      code: 'ArrowDown', keyboard: KEYBOARD, sessionLoaded: true, target,
    }).capture, true);
  }
});

test('modified shortcuts pass through', () => {
  const { keys, pressed } = handler();
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    const event = fakeEvent('ArrowDown', body, extra);
    assert.equal(keys.keydown(event), false);
    assert.equal(event.prevented, 0);
  }
  assert.equal(pressed.size, 0);
});

test('keyup releases even if focus moved into a text field', () => {
  const { keys, pressed } = handler();
  keys.keydown(fakeEvent('KeyX', body));
  assert.deepEqual([...pressed], ['button.a']);
  const up = fakeEvent('KeyX', { tagName: 'INPUT', type: 'text' });
  assert.equal(keys.keyup(up), false, 'no capture inside text entry');
  assert.equal(up.prevented, 0);
  assert.equal(pressed.size, 0, 'but the field never sticks');
});
