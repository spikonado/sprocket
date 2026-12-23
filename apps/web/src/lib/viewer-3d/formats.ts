export type ModelFormat = 'step' | 'iges' | 'brep' | 'stl' | 'obj' | '3mf' | 'glb' | 'gltf' | 'ply';

export const MODEL_FILE = /\.(?:step|stp|iges|igs|brep|brp|stl|obj|3mf|glb|gltf|ply)$/i;

const FORMAT_BY_EXTENSION = new Map<string, ModelFormat>([
	['step', 'step'],
	['stp', 'step'],
	['iges', 'iges'],
	['igs', 'iges'],
	['brep', 'brep'],
	['brp', 'brep'],
	['stl', 'stl'],
	['obj', 'obj'],
	['3mf', '3mf'],
	['glb', 'glb'],
	['gltf', 'gltf'],
	['ply', 'ply']
]);

const FORMAT_LABELS: Record<ModelFormat, string> = {
	step: 'STEP',
	iges: 'IGES',
	brep: 'BREP',
	stl: 'STL',
	obj: 'OBJ',
	'3mf': '3MF',
	glb: 'GLB',
	gltf: 'glTF',
	ply: 'PLY'
};

export function detectModelFormat(path: string): ModelFormat | null {
	const dot = path.lastIndexOf('.');

	if (dot < 0) return null;

	return FORMAT_BY_EXTENSION.get(path.slice(dot + 1).toLowerCase()) ?? null;
}

export function modelFormatLabel(format: ModelFormat): string {
	return FORMAT_LABELS[format];
}
