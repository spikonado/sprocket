import { describe, expect, it } from 'vitest';
import { zipSync } from 'three/addons/libs/fflate.module.js';
import { loadModel } from '$lib/model-viewer/loaders';
import { detectModelFormat } from '$lib/viewer-3d/formats';

describe('3D model loaders and format detection', () => {
	it('preserves literal # and ? in filesystem paths while stripping URL queries when requested', () => {
		expect(detectModelFormat('cad/bracket#2.stl')).toBe('stl');
		expect(detectModelFormat('cad/part?rev1.step')).toBe('step');
		expect(detectModelFormat('cad/part.step?v=2#section', { stripQuery: true })).toBe('step');
	});

	it('parses a zipped 3MF archive without DOMParser', async () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <basematerials id="1">
      <base name="Red" displaycolor="#E05252" />
    </basematerials>
    <object id="2" name="Triangle" pid="1" pindex="0" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="10" y="0" z="0" />
          <vertex x="0" y="10" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="2" />
  </build>
</model>`;

		const zipped = zipSync({ '3D/3dmodel.model': new TextEncoder().encode(xml) });
		const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
		const loaded = await loadModel(buffer, '3mf', 'triangle.3mf');

		expect(loaded.zUp).toBe(true);
		expect(loaded.triangles).toBe(1);
		expect(loaded.parts).toHaveLength(1);
		expect(loaded.parts[0]?.name).toBe('Triangle');
	});
});
