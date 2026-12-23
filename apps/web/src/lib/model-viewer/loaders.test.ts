import { describe, expect, it } from 'vitest';
import { zipSync } from 'three/addons/libs/fflate.module.js';
import { loadModel } from '$lib/model-viewer/loaders';
import { workspaceFileUrl } from '$lib/chat/markdown-images';
import { detectModelFormat } from '$lib/viewer-3d/formats';

describe('3D model loaders and format detection', () => {
	it('preserves literal # and ? in filesystem paths and workspace model URLs', () => {
		expect(detectModelFormat('cad/bracket#2.stl')).toBe('stl');
		expect(detectModelFormat('cad/part?rev1.step')).toBe('step');

		const hashUrl = workspaceFileUrl('model', {
			workspacePath: '/repo',
			path: 'cad/bracket#2.stl'
		});

		const queryUrl = workspaceFileUrl('model', {
			workspacePath: '/repo',
			path: 'cad/part?rev1.step'
		});

		expect(hashUrl).toContain('path=cad%2Fbracket%232.stl');
		expect(queryUrl).toContain('path=cad%2Fpart%3Frev1.step');
	});

	it('parses a zipped 3MF archive with StartPart rels and prefixed XML namespaces without DOMParser', async () => {
		const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/primary.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;

		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<core:model unit="millimeter" xmlns:core="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <!-- comment with <core:object id="999" /> should be ignored -->
  <core:metadata name="Description"><![CDATA[<!-- <core:build><core:item objectid="999" /></core:build> -->]]></core:metadata>
  <core:resources>
    <core:basematerials id="1">
      <core:base name="Red" displaycolor="#E05252" />
    </core:basematerials>
    <core:object id="2" name="Triangle" pid="1" pindex="0" type="model">
      <core:mesh>
        <core:vertices>
          <core:vertex x="0" y="0" z="0" />
          <core:vertex x="10" y="0" z="0" />
          <core:vertex x="0" y="10" z="0" />
        </core:vertices>
        <core:triangles>
          <core:triangle v1="0" v2="1" v3="2" />
        </core:triangles>
      </core:mesh>
    </core:object>
  </core:resources>
  <core:build>
    <core:item objectid="2" />
  </core:build>
</core:model>`;

		const zipped = zipSync({
			'_rels/.rels': new TextEncoder().encode(rels),
			'3D/primary.model': new TextEncoder().encode(xml),
			'3D/unused.model': new TextEncoder().encode(xml)
		});

		const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
		const loaded = await loadModel(buffer, '3mf', 'triangle.3mf');

		expect(loaded.zUp).toBe(true);
		expect(loaded.triangles).toBe(1);
		expect(loaded.parts).toHaveLength(1);
		expect(loaded.parts[0]?.name).toBe('Triangle');
	});
});
