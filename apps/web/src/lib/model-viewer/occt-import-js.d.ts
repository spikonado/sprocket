declare module 'occt-import-js' {
	export type OcctBrepFace = {
		first: number;
		last: number;
		color?: [number, number, number] | null;
	};

	export type OcctMesh = {
		name?: string;
		color?: [number, number, number];
		attributes: {
			position: { array: number[] };
			normal?: { array: number[] };
		};
		index: { array: number[] };
		brep_faces?: OcctBrepFace[];
	};

	export type OcctResult = {
		success: boolean;
		meshes: OcctMesh[];
	};

	export type OcctReadParams = {
		linearUnit?: string;
		linearDeflectionType?: string;
		linearDeflection?: number;
		angularDeflection?: number;
	};

	export type OcctInitConfig = {
		locateFile?: (name: string) => string;
	};

	export type OcctModule = {
		ReadStepFile: (bytes: Uint8Array, params: OcctReadParams | null) => OcctResult;
		ReadIgesFile: (bytes: Uint8Array, params: OcctReadParams | null) => OcctResult;
		ReadBrepFile: (bytes: Uint8Array, params: OcctReadParams | null) => OcctResult;
	};

	export default function occtimportjs(config?: OcctInitConfig): Promise<OcctModule>;
}
