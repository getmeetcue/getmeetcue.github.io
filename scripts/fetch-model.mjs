// Downloads the voice model (3D-Speaker CAM++, Apache-2.0) that tells speakers apart.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = new URL('../resources/models/voice.onnx', import.meta.url);
const SOURCE =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx';
const SHA256 = '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5';
const sha = (data) => createHash('sha256').update(data).digest('hex');

if (existsSync(FILE) && sha(readFileSync(FILE)) === SHA256) process.exit();
const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const data = Buffer.from(await response.arrayBuffer());
if (sha(data) !== SHA256) throw new Error('The model does not match its checksum');
mkdirSync(new URL('.', FILE), { recursive: true });
writeFileSync(FILE, data);
