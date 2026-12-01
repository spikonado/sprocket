import { v, type Validator } from 'convex/values';

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export type JsonObject = {
	[key: string]: JsonValue;
};

export function isJsonString<T>(value: T): value is Extract<T, string> {
	return Object.prototype.toString.call(value) === '[object String]' && !(value instanceof String);
}

export function isJsonObject<T>(value: T): value is Extract<T, JsonObject> {
	return value !== null && value !== undefined && !Array.isArray(value) && Object(value) === value;
}

/** Convex validators cannot be recursive; an unrolled union rejects deeply nested tool payloads. */
export const vJsonValue: Validator<JsonValue, 'required', string> = v.any();
