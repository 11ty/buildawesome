import { ArgumentHelper } from "../Data/DataSourceLocation.js";

// Location-aware values are objects, so compare what they wrap
function isSame(a, b) {
	return ArgumentHelper.unwrap(a) === ArgumentHelper.unwrap(b);
}

export function findCollectionItemIndex(collection, page) {
	let j = 0;
	for (let item of collection) {
		if (
			isSame(item.inputPath, page.inputPath) &&
			(isSame(item.outputPath, page.outputPath) || isSame(item.url, page.url))
		) {
			return j;
		}
		j++;
	}
}

export default function getCollectionItem(collection, page, modifier = 0) {
	let index = findCollectionItemIndex(collection, page);

	if (index !== undefined && collection?.length) {
		if (index + modifier >= 0 && index + modifier < collection.length) {
			return collection[index + modifier];
		}
	}
}
