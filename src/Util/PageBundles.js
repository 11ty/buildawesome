// Each bundle manager, with the code the page at `url` added to it by bucket
export function getPageBundles(templateConfig, url) {
	return Object.entries(templateConfig.userConfig.getBundleManagers?.() ?? {}).map(
		([name, manager]) => ({ name, manager, buckets: manager.pages?.[url] }),
	);
}

function copyBuckets(buckets) {
	return (
		buckets &&
		Object.fromEntries(Object.entries(buckets).map(([bucket, code]) => [bucket, new Set(code)]))
	);
}

// Returns a function that puts the bundled code of the page at `url` back as it is now
export function snapshotPageBundles(templateConfig, url) {
	let bundles = getPageBundles(templateConfig, url).map(({ manager, buckets }) => [
		manager,
		copyBuckets(buckets),
	]);

	return () => {
		for (let [manager, buckets] of bundles) {
			if (!manager.pages || url === undefined) {
				continue;
			}
			if (buckets) {
				// Copied again, as transforms change them (e.g. hoisting)
				manager.pages[url] = copyBuckets(buckets);
			} else {
				delete manager.pages[url];
			}
		}
	};
}
