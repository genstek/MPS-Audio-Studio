/* global AudioWorkletProcessor, registerProcessor, sampleRate -- AudioWorkletGlobalScope */
import { createStemDelay } from './stem-delay.js';
import { createStemDepth } from './stem-depth.js';

const CREATE = { delay: createStemDelay, depth: createStemDepth };

// Live per-stem delay (LAS-259) or early reflections (LAS-260), the same code the export runs. The `epoch` parameter
// clears the echoes when its value changes: as a parameter it does so at a set time on the audio
// clock, which a message could not promise.
class StemDelayProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'epoch', defaultValue: 0, automationRate: 'k-rate' }]; }

  constructor({ processorOptions }) {
    super();
    this.delay = CREATE[processorOptions.kind](processorOptions.settings, sampleRate);
    this.epoch = 0;
    this.silence = new Float32Array(128);
    this.running = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.running = false;
      else this.delay.setSettings(data); // validated before it is sent
    };
  }

  process([input], [[left, right]], { epoch }) {
    if (!this.running) return false; // lets the browser end the processor (see chain.worklet.js)
    if (epoch[0] !== this.epoch) {
      this.epoch = epoch[0];
      this.delay.reset();
    }
    if (this.silence.length < left.length) this.silence = new Float32Array(left.length);
    this.delay.process(input[0] ?? this.silence, input[1] ?? input[0] ?? this.silence, left, right, left.length);
    return true;
  }
}

registerProcessor('mps-stem-delay', StemDelayProcessor);
