import test from 'node:test';
import assert from 'node:assert/strict';
import { describeSpeechError, mergeTranscript, recognitionCtor, startDictation, type RecognitionLike } from './speech';

test('dictation appends to existing text with clean spacing, including Arabic', () => {
  assert.equal(mergeTranscript('', 'make the hair curly', ''), 'make the hair curly');
  assert.equal(mergeTranscript('Region one:', 'brighter', 'eyes'), 'Region one: brighter eyes');
  assert.equal(mergeTranscript('line\n', 'next', ''), 'line\nnext');
  assert.equal(mergeTranscript('أريد', 'وجه كرتوني', ''), 'أريد وجه كرتوني');
  assert.equal(mergeTranscript('keep', '', ''), 'keep');
});

test('detects SpeechRecognition or the webkit prefix', () => {
  class A {} class B {}
  assert.equal(recognitionCtor({ SpeechRecognition: A }), A);
  assert.equal(recognitionCtor({ webkitSpeechRecognition: B }), B);
  assert.equal(recognitionCtor({}), null);
  assert.match(describeSpeechError('not-allowed'), /https/);
});

test('streams interim + final results, one session at a time, in the chosen language', () => {
  const instances: FakeRec[] = [];
  class FakeRec implements RecognitionLike {
    lang = ''; continuous = false; interimResults = false; maxAlternatives = 0;
    onresult: RecognitionLike['onresult'] = null; onerror: RecognitionLike['onerror'] = null; onend: RecognitionLike['onend'] = null; onstart: RecognitionLike['onstart'] = null;
    stopped = false;
    constructor() { instances.push(this); }
    start() { this.onstart?.(); }
    stop() { this.stopped = true; this.onend?.(); }
    abort() { this.stop(); }
  }
  const updates: string[] = []; let ended = '';
  startDictation('ar-EG', { onUpdate: (f, i) => updates.push(`${f}|${i}`), onEnd: f => { ended = f; }, onError: () => {} }, FakeRec);
  const rec = instances[0];
  assert.equal(rec.lang, 'ar-EG'); assert.equal(rec.interimResults, true);
  rec.onresult!({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'وجه' } }] });
  rec.onresult!({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'وجه كرتوني' } }] });
  assert.deepEqual(updates, ['|وجه', 'وجه كرتوني|']);
  startDictation('en-US', { onUpdate: () => {}, onEnd: () => {}, onError: () => {} }, FakeRec);
  assert.equal(rec.stopped, true, 'starting a second dictation stops the first');
  assert.equal(ended, 'وجه كرتوني');
  let err = '';
  startDictation('en-US', { onUpdate: () => {}, onEnd: () => {}, onError: m => { err = m; } }, null);
  assert.match(err, /not supported|isn’t supported/);
});
