export type TemplateData = Record<string, any>;

/** A template engine class from `@11ty/client/liquid`, `@11ty/client/njk`, or `@11ty/client/md`. */
export declare abstract class TemplateEngine {
	private readonly __templateEngine: true;
}

export type Plugin<Options = any> = ($config: UserConfig, options?: Options) => any;

/** A loose subset of the Configuration API; see https://www.11ty.dev/docs/config/ for the rest. */
export interface UserConfig {
	addEngine(fileExtension: string, engine: typeof TemplateEngine): void;
	addTemplate(virtualInputPath: string, content: unknown, data?: TemplateData): void;
	addPlugin<Options>(plugin: Plugin<Options>, options?: Options): void | Promise<void>;
	addFilter(name: string, callback: (...args: any[]) => any): void;
	addShortcode(name: string, callback: (...args: any[]) => any): void;
	addPairedShortcode(name: string, callback: (content: string, ...args: any[]) => any): void;
	addGlobalData(name: string, data: unknown): this;
	addCollection(name: string, callback: (collectionApi: any) => any): void;
	setTemplateFormats(formats: string | string[]): void;
	setMarkdownTemplateEngine(engine: string | false): void;
	setHtmlTemplateEngine(engine: string | false): void;
	[key: string]: any;
}

export type ConfigurationApi = ($config: UserConfig) => unknown;

export interface CoreOptions {
	/** The input directory (or a single input file). */
	input?: string;
	/** The output directory. */
	output?: string;
	source?: "cli" | "script";
	runMode?: "build" | "serve" | "watch";
	/** Runs a full build without writing to the file system. */
	dryRun?: boolean;
	configPath?: string | string[];
	pathPrefix?: string;
	quietMode?: boolean;
	inputDir?: string;
	loader?: "esm" | "cjs" | "auto";
	/** A configuration callback that receives the Configuration API. */
	config?: ConfigurationApi;
}

export interface JsonResult {
	url: string | false;
	inputPath: string;
	outputPath: string | false;
	rawInput: unknown;
	content: string;
	data?: TemplateData;
}

export declare class BuildAwesome {
	constructor(options?: CoreOptions, templateConfig?: any);
	constructor(
		input?: string,
		output?: string,
		options?: Omit<CoreOptions, "input" | "output">,
		templateConfig?: any,
	);
	static getVersion(): string;
	getVersion(): string;
	toJSON(): Promise<JsonResult[]>;
	write(subtype?: "templates" | "copy"): Promise<any>;
	[key: string]: any;
}

export { BuildAwesome as Eleventy };
