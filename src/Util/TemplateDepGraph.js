import { DepGraph as DependencyGraph } from "dependency-graph";
import { createDebug } from "./DebugLogUtil.js";

const debug = createDebug("TemplateDepGraph");

const COLLECTION_PREFIX = "__collection:";

export class TemplateDepGraph extends DependencyGraph {
	static STAGES = ["[basic]", "[userconfig]", "[keys]", "all"];

	#configCollectionNames = new Set();
	#tagConsumers = new Map();
	#tagConsumerEdges = new Set();

	constructor() {
		// BREAKING TODO move this back to non-circular with errors
		super({ circular: true });

		let previous;
		// establish stage relationships, all uses keys, keys uses userconfig, userconfig uses tags
		for (let stageName of TemplateDepGraph.STAGES.filter(Boolean).reverse()) {
			let stageKey = `${COLLECTION_PREFIX}${stageName}`;
			if (previous) {
				this.uses(previous, stageKey);
			}
			previous = stageKey;
		}
	}

	// Private state is included so a restored graph orders collections the same way
	toJSON() {
		return {
			nodes: Object.fromEntries(this.nodes),
			outgoingEdges: Object.fromEntries(this.outgoingEdges),
			incomingEdges: Object.fromEntries(this.incomingEdges),
			circular: this.circular,
			configCollectionNames: Array.from(this.#configCollectionNames),
			tagConsumers: Object.fromEntries(this.#tagConsumers),
			tagConsumerEdges: Array.from(this.#tagConsumerEdges),
		};
	}

	static fromJSON(obj) {
		let graph = new TemplateDepGraph();
		graph.nodes = new Map(Object.entries(obj.nodes));
		graph.outgoingEdges = new Map(Object.entries(obj.outgoingEdges));
		graph.incomingEdges = new Map(Object.entries(obj.incomingEdges));
		graph.#configCollectionNames = new Set(obj.configCollectionNames);
		graph.#tagConsumers = new Map(Object.entries(obj.tagConsumers));
		graph.#tagConsumerEdges = new Set(obj.tagConsumerEdges);
		return graph;
	}

	uses(from, to) {
		this.addDependency(from, to);
	}

	addTag(tagName, type) {
		if (
			tagName === "all" ||
			(tagName.startsWith("[") && tagName.endsWith("]")) ||
			this.#configCollectionNames.has(tagName)
		) {
			return;
		}
		if (!type) {
			throw new Error(
				`Missing tag type for addTag. Expecting one of ${TemplateDepGraph.STAGES.map((entry) => entry.slice(1, -1)).join(" or ")}. Received: ${type}`,
			);
		}

		debug("collection type %o uses tag %o", tagName, type);

		this.uses(`${COLLECTION_PREFIX}[${type}]`, `${COLLECTION_PREFIX}${tagName}`);
	}

	addConfigCollectionName(collectionName) {
		if (collectionName === "all") {
			return;
		}

		this.#configCollectionNames.add(collectionName);
		// Collection relationships to `[userconfig]` are added last, in unfilteredOrder()
	}

	cleanupCollectionNames(collectionNames = []) {
		let s = new Set(collectionNames);
		if (s.has("[userconfig]")) {
			return collectionNames;
		}

		let hasAnyConfigCollections = collectionNames.find((name) => {
			if (this.#configCollectionNames.has(name)) {
				return true;
			}
			return false;
		});

		if (hasAnyConfigCollections) {
			s.add("[userconfig]");
		}

		return Array.from(s);
	}

	addTemplate(filePath, consumes = [], publishesTo = []) {
		// Move to the beginning if it doesn’t consume anything
		if (consumes.length === 0) {
			this.uses(`${COLLECTION_PREFIX}[basic]`, filePath);
		}

		consumes = this.cleanupCollectionNames(consumes);
		if (consumes.length > 0) {
			this.#tagConsumers.set(filePath, consumes);
		} else {
			this.#tagConsumers.delete(filePath);
		}

		publishesTo = this.cleanupCollectionNames(publishesTo);
		// Can’t consume AND publish to `all` simultaneously
		let consumesAll = consumes.includes("all");
		if (consumesAll) {
			publishesTo = publishesTo.filter((entry) => entry !== "all");
		}

		debug("%o consumes %o and publishes to %o", filePath, consumes, publishesTo);

		for (let collectionName of publishesTo) {
			if (!consumesAll) {
				let tagType = "basic";

				let consumesUserConfigCollection = consumes.includes("[userconfig]");
				if (consumesUserConfigCollection) {
					// must finish before [keys]
					tagType = "keys";
				}

				this.addTag(collectionName, tagType);
			}

			this.uses(`${COLLECTION_PREFIX}${collectionName}`, filePath);
		}

		for (let collectionName of consumes) {
			this.uses(filePath, `${COLLECTION_PREFIX}${collectionName}`);

			let stageIndex = TemplateDepGraph.STAGES.indexOf(collectionName);
			let nextStage = stageIndex > 0 ? TemplateDepGraph.STAGES[stageIndex + 1] : undefined;
			if (nextStage) {
				this.uses(`${COLLECTION_PREFIX}${nextStage}`, filePath);
			}
		}
	}

	addDependency(from, to) {
		if (!this.hasNode(from)) {
			this.addNode(from);
		}
		if (!this.hasNode(to)) {
			this.addNode(to);
		}

		// Edges are re-added every build: check the shorter side (e.g. not every template in a collection)
		let outgoing = this.outgoingEdges.get(from);
		let incoming = this.incomingEdges.get(to);
		let exists =
			outgoing.length <= incoming.length ? outgoing.includes(to) : incoming.includes(from);
		if (!exists) {
			outgoing.push(to);
			incoming.push(from);
		}
	}

	#isBasicTag(tagName) {
		if (
			tagName === "all" ||
			(tagName.startsWith("[") && tagName.endsWith("]")) ||
			this.#configCollectionNames.has(tagName)
		) {
			return false;
		}

		let node = `${COLLECTION_PREFIX}${tagName}`;
		if (!this.hasNode(node)) {
			return true;
		}

		let deps = this.dependenciesOf(node);
		return (
			!deps.includes(`${COLLECTION_PREFIX}[userconfig]`) &&
			!deps.includes(`${COLLECTION_PREFIX}[keys]`)
		);
	}

	// Templates consuming only basic tags (e.g. paginating over one) must be in collections before config collections run, Issue #4326
	#addTagConsumersBeforeConfigCollections() {
		let userconfigKey = `${COLLECTION_PREFIX}[userconfig]`;
		for (let filePath of this.#tagConsumerEdges) {
			if (this.hasNode(filePath)) {
				this.removeDependency(userconfigKey, filePath);
			}
		}
		this.#tagConsumerEdges.clear();

		// New edges start at `[userconfig]`, so they can’t change a tag’s result within this pass
		let basicTags = new Map();
		let isBasicTag = (tagName) => {
			if (!basicTags.has(tagName)) {
				basicTags.set(tagName, this.#isBasicTag(tagName));
			}
			return basicTags.get(tagName);
		};

		for (let [filePath, consumes] of this.#tagConsumers) {
			if (this.hasNode(filePath) && consumes.every(isBasicTag)) {
				this.uses(userconfigKey, filePath);
				this.#tagConsumerEdges.add(filePath);
			}
		}
	}

	// A tag published by a config collection consumer resolves at `[keys]`, not `[basic]`, Issue #3931
	#removeBasicEdgesFromKeysTags() {
		let basicKey = `${COLLECTION_PREFIX}[basic]`;
		let keysKey = `${COLLECTION_PREFIX}[keys]`;
		for (let tagNode of this.outgoingEdges.get(keysKey)) {
			if (!tagNode.startsWith(`${COLLECTION_PREFIX}[`)) {
				this.removeDependency(basicKey, tagNode);
			}
		}
	}

	unfilteredOrder() {
		// these need to be added last, after the template map has been added (see addConfigCollectionName)
		for (let collectionName of this.#configCollectionNames) {
			this.uses(`${COLLECTION_PREFIX}[keys]`, `${COLLECTION_PREFIX}${collectionName}`);
			// Templates that consume nothing must be in collections before config collections run, Issue #3931
			this.uses(`${COLLECTION_PREFIX}${collectionName}`, `${COLLECTION_PREFIX}[userconfig]`);
		}

		this.#removeBasicEdgesFromKeysTags();
		this.#addTagConsumersBeforeConfigCollections();

		return super.overallOrder();
	}

	overallOrder() {
		let unfiltered = this.unfilteredOrder();

		let filtered = unfiltered.filter((entry) => {
			if (entry === `${COLLECTION_PREFIX}[keys]`) {
				return true;
			}
			return !entry.startsWith(`${COLLECTION_PREFIX}[`) && !entry.endsWith("]");
		});

		let allKey = `${COLLECTION_PREFIX}all`;
		// Add another collections.all entry to the end (if not already the last one)
		if (filtered[filtered.length - 1] !== allKey) {
			filtered.push(allKey);
		}

		return filtered;
	}
}
