import { validateStemDelay } from './stem-delay.js';
import workletUrl from './stem-delay.worklet.js?worker&url';

// The live delay of one stem (LAS-259). clear(time) forgets all echoes at that context time.
export async function createStemDelayNode(context, settings) {
  await context.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(context, 'mps-stem-delay', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', // a mono stem feeds both sides
    processorOptions: { settings: validateStemDelay(settings) },
  });
  const epoch = node.parameters.get('epoch');
  let count = 0;
  return {
    node,
    setSettings: next => node.port.postMessage(validateStemDelay(next)),
    clear: time => epoch.setValueAtTime(++count, time),
  };
}
