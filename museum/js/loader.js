import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

/* One loader for every model. It also reads Draco-compressed files, which download much faster. */
const draco = new DRACOLoader();
draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/draco/gltf/');
export const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(draco);
