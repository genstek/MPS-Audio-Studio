/* global AudioWorkletProcessor, registerProcessor, sampleRate -- AudioWorkletGlobalScope */
import { createChain } from './chain.js';
import { createLiveMeters } from './live-meters.js';

// Real-time preview of the mastering chain (LAS-27). The same createChain() code renders exports
// offline, so preview and export share one implementation. Settings arrive as messages; meters
// (largest gain reduction since the last report) are posted about 30 times a second,
// and every 100 ms with `output`: loudness, true peak and correlation of what the chain put out.
const METER_INTERVAL_SECONDS = 1 / 30;

class ChainProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.chain = createChain(processorOptions.params, sampleRate, processorOptions.channelCount);
    this.meterEvery = Math.round(METER_INTERVAL_SECONDS * sampleRate);
    this.sinceMeter = 0;
    this.multibandLow = this.multibandMid = this.multibandHigh = 0;
    this.deEsserPeak = 0;
    this.compressorPeak = 0;
    this.limiterPeak = 0;
    this.sendMeters = false;
    this.output = createLiveMeters(sampleRate, processorOptions.channelCount);
    this.reading = null;
    this.running = true;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'stop') { this.running = false; return; }
      // LAS-64: clear every state (reverb tail, limiter delay) when the track is removed or replaced.
      if (data.type === 'reset') { this.chain.reset(); this.forgetReadings(); return; }
      if (data.type === 'listen') { this.chain.setListen(data.on); return; } // the de-esser's band alone
      if (data.type === 'meters') { this.sendMeters = data.enabled; this.forgetReadings(); return; }
      if (data.type !== 'params') return;
      try {
        this.chain.setParams(data.params);
        this.port.postMessage({ type: 'applied', id: data.id, warnings: this.chain.warnings });
      } catch (error) {
        // Invalid settings are refused; the chain keeps running with the previous ones.
        this.port.postMessage({ type: 'refused', id: data.id, message: error.message });
      }
    };
    this.port.postMessage({ type: 'ready', latency: this.chain.latency, warnings: this.chain.warnings });
  }

  // Nothing measured before a reset is posted after it.
  forgetReadings() {
    this.output.reset();
    this.reading = null;
    this.deEsserPeak = 0;
    this.compressorPeak = 0;
    this.limiterPeak = 0;
  }

  // Returning true keeps a processor computing, also after its node is disconnected and forgotten: only
  // `false`, after the stop message, lets the browser end it.
  process(inputs, outputs) {
    if (!this.running) return false;
    const output = outputs[0];
    const frames = output[0].length;
    this.chain.process(inputs[0], output, frames);
    if (!this.sendMeters) return true;
    const { deEsserGainReductionDb, multibandLowGainReductionDb, multibandMidGainReductionDb, multibandHighGainReductionDb, compressorGainReductionDb, limiterGainReductionDb } = this.chain.meters;
    this.deEsserPeak = Math.max(this.deEsserPeak, deEsserGainReductionDb);
    this.multibandLow = Math.max(this.multibandLow, multibandLowGainReductionDb);
    this.multibandMid = Math.max(this.multibandMid, multibandMidGainReductionDb);
    this.multibandHigh = Math.max(this.multibandHigh, multibandHighGainReductionDb);
    this.compressorPeak = Math.max(this.compressorPeak, compressorGainReductionDb);
    this.limiterPeak = Math.max(this.limiterPeak, limiterGainReductionDb);
    this.reading = this.output.process(output, frames) ?? this.reading;
    this.sinceMeter += frames;
    if (this.sinceMeter >= this.meterEvery) {
      const { multibandLow: low, multibandMid: mid, multibandHigh: high } = this;
      this.port.postMessage({ type: 'meters', deEsserGainReductionDb: this.deEsserPeak, multibandGainReductionDb: Math.max(low, mid, high), multibandLowGainReductionDb: low, multibandMidGainReductionDb: mid, multibandHighGainReductionDb: high, compressorGainReductionDb: this.compressorPeak, limiterGainReductionDb: this.limiterPeak, dynamicGains: this.chain.dynamicGains, output: this.reading });
      this.reading = null;
      this.sinceMeter = 0;
      this.deEsserPeak = 0;
      this.multibandLow = this.multibandMid = this.multibandHigh = 0;
      this.compressorPeak = 0;
      this.limiterPeak = 0;
    }
    return true;
  }
}

registerProcessor('mps-chain', ChainProcessor);
