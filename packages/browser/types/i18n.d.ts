import type { Plugin } from "./index.js";

export interface I18nPluginOptions {
	defaultLanguage?: string;
	/** Skips language code detection, e.g. `["en", "es"]`. */
	languages?: string[];
	filters?: {
		url?: string;
		links?: string;
	};
	errorMode?: "strict" | "allow-fallback" | "never";
}

export declare const I18nPlugin: Plugin<I18nPluginOptions>;
