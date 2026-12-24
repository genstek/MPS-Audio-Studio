import { validateStemDelay } from './stem-delay.js';
import { validateStemDepth } from './stem-depth.js';
import workletUrl from './stem-delay.worklet.js?worker&url';

// A live echo processor of one stem: its delay (LAS-259) or its early reflections (LAS-260).
// clear(time) forgets everything stored at that context time.
async function createNode(context, kind, validate, settings) {
  await context.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(context, 'mps-stem-delay', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', // a mono stem feeds both sides
    processorOptions: { kind, settings: validate(settings) },
  });
  const epoch = node.parameters.get('epoch');
  let count = 0;
  return {
    node,
    setSettings: next => node.port.postMessage(validate(next)),
    clear: time => epoch.setValueAtTime(++count, time),
    dispose() {
      node.disconnect();
      node.port.postMessage('stop');
    },
  };
}
export const createStemDelayNode = (context, settings) => createNode(context, 'delay', validateStemDelay, settings);
export const createStemDepthNode = (context, settings) => createNode(context, 'depth', validateStemDepth, settings);
