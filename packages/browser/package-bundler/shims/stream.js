// memfs only needs these for createReadStream/createWriteStream, which the browser bundle does not support.
function unsupported(name) {
	return function () {
		throw new Error(`stream.${name} is not supported in @11ty/client.`);
	};
}

export const Readable = unsupported("Readable");
export const Writable = unsupported("Writable");
