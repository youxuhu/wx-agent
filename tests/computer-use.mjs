import assert from 'node:assert/strict';
import {createJiti} from './helpers.mjs';

const jiti = createJiti(import.meta.url);
const gate = await jiti.import('../extensions/computer-use/gate.ts');
const ui = await jiti.import('../extensions/computer-use/ui.ts');

const base = {
  action: 'left_click', firstOfTask: false, actionsSinceFull: 1, focusChanged: false,
  prevBlocked: false, treeChanged: 0, hadPrevTree: true, repeat: false, a11yAvailable: true,
};
assert.equal(gate.decideLevel({...base, action: 'screenshot'}).level, 'full');
assert.equal(gate.decideLevel({...base, firstOfTask: true}).level, 'full');
assert.equal(gate.decideLevel({...base, focusChanged: true}).level, 'full');
assert.equal(gate.decideLevel({...base, prevBlocked: true}).level, 'full');
assert.equal(gate.decideLevel({...base, actionsSinceFull: 10}).level, 'full');
assert.equal(gate.decideLevel({...base, treeChanged: 0.4}).level, 'full');
assert.equal(gate.decideLevel({...base, a11yAvailable: false}).level, 'minimal');
assert.equal(gate.decideLevel({...base, repeat: true}).level, 'minimal');
assert.equal(gate.decideLevel(base).level, 'tree');

const raw = {role: 'AXGroup', title: '', value: '', focused: false, children: [
  {role: 'AXButton', title: '确定', value: '', focused: true, x: 10, y: 20, w: 40, h: 16},
  {role: 'AXGroup', title: '', value: '', focused: false},
]};
const tree = gate.mergeRawAx(raw, 2);
assert.equal(tree.role, 'Group');
assert.equal(tree.children[0].label, '确定');
assert.equal(tree.children[0].bounds.width, 40);
assert.equal(tree.children[0].center.x, 30);
assert.equal(gate.buildWidgetIndex(tree).get(2).y, 28);
assert.equal(tree.children.length, 1, 'unlabeled geometry-less leaf is pruned and the node cap holds');

const same = gate.treeSample(tree);
assert.equal(gate.treeChangedFraction(same, same), 0);
assert.equal(gate.treeChangedFraction(same, {count: same.count + 20, sample: ['other']}), 1);
assert.equal(gate.rasterToLogical({x: 200, y: 100}, {width: 200, height: 100}, {width: 100, height: 50}).x, 100);
assert.equal(gate.scrollDirection({x: 0, y: -80, width: 20, height: 20}, {width: 100, height: 100}), 'up');
assert.equal(gate.scrollDirection({x: 10, y: 10, width: 20, height: 20}, {width: 100, height: 100}), null);
assert.equal(gate.scrollDirection({x: 120, y: 10, width: 20, height: 20}, {width: 100, height: 100}), 'right');

const win = (app, title, focused) => ({pid: 1, title, appName: app, bounds: {x: 0, y: 0, width: 10, height: 10}, isFocused: focused});
assert.equal(gate.detectBlocked({mutating: true, hash: 'a', prevHash: 'a', windows: [], prevWindows: [], knownWindows: null}).kind, 'no-progress');
assert.equal(gate.detectBlocked({mutating: true, hash: 'b', prevHash: 'a', windows: [win('Safari', 'a', true)], prevWindows: [win('Terminal', 'b', true)], knownWindows: new Set()}).kind, 'focus-change');
assert.equal(gate.detectBlocked({mutating: true, hash: 'b', prevHash: 'a', windows: [win('Safari', 'popup', true)], prevWindows: [win('Safari', 'main', true)], knownWindows: new Set(['Safari::main'])}).kind, 'popup');

const deep = {index: 1, role: 'Group', label: 'root', center: {x: 0, y: 0}, clickable: false, focused: false, children: []};
let n = deep;
for (let i = 0; i < 220; i++) {
  const child = {index: i + 2, role: 'Button', label: 'x'.repeat(90), center: {x: i, y: i}, clickable: true, focused: false, children: []};
  n.children = [child];
  n = child;
}
const rendered = ui.formatObservation({action: 'screenshot', target: 'shot', ok: true, round: 1, maxRounds: 60, obs: {level: 'full', coordSpace: 'raster', windows: [{...win('App', 't', true), windowId: 9}], blocked: null, stateHash: '0123456789abcdef', widgetTree: deep, pendingVerification: true, captureNote: 'window 9'}});
assert.match(rendered, /已截断/);
assert.match(rendered, /pendingVerification: true/);
assert.match(rendered, /App#9\*/);
assert.match(rendered, /capture: window 9/);
assert.ok(rendered.split('\n').length <= 210);
console.log('PASS: computer-use observation policy, bounds, scroll direction, and render cap');
