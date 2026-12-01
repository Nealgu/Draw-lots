const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseParticipants, getEligibleParticipants, pickWinner } = require('../lottery.js');

test('parses pasted names in order and removes blank and duplicate entries', () => {
  const input = '\r\n 张三,李四， 王五；赵六;孙七、周八\n张三\n Alex Chen \nalex chen\n';
  assert.deepEqual(parseParticipants(input), [
    '张三', '李四', '王五', '赵六', '孙七', '周八', 'Alex Chen', 'alex chen'
  ]);
  assert.deepEqual(parseParticipants('  \n；, '), []);
  assert.deepEqual(parseParticipants(null), []);
});

test('excludes exact previous winners and leaves the original roster intact', () => {
  const names = ['Alex Chen', 'alex chen', '张三'];
  assert.deepEqual(getEligibleParticipants(names, ['张三', 'Alex Chen']), ['alex chen']);
  assert.deepEqual(names, ['Alex Chen', 'alex chen', '张三']);
  assert.equal(pickWinner(getEligibleParticipants(names, names)), null);
  assert.equal(pickWinner(getEligibleParticipants(names, ['张三', 'alex chen'])), 'Alex Chen');
});

test('browser global rejects excess random values before selecting a winner', () => {
  const samples = [0xffffffff, 2];
  const context = {
    crypto: {
      getRandomValues(target) {
        target[0] = samples.shift();
      }
    }
  };
  const source = fs.readFileSync(require.resolve('../lottery.js'), 'utf8');
  vm.runInNewContext(source, context);
  assert.equal(context.Lottery.pickWinner(['张三', '李四', '王五']), '王五');
  assert.equal(samples.length, 0);
});
