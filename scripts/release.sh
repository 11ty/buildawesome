if ! npm ci; then
	echo 'Release error: npm ci command failed.'
	exit 1
fi

if [ -z "$NPM_BUILDAWESOME_PUBLISH_TAG" ]; then
  echo 'Release error: missing NPM_BUILDAWESOME_PUBLISH_TAG environment variable'
	exit 1
fi

if [ -z "$NPM_ELEVENTY_PUBLISH_TAG" ]; then
  echo 'Release error: missing NPM_ELEVENTY_PUBLISH_TAG environment variable'
	exit 1
fi

# Each package publishes only if its own build steps pass; any failure fails the job at the end.
FAILED=0

# Generate types for files listed in tsconfig.json
# npm stage publish requires npm 11.15 or newer.
npm run typescript \
	&& npm stage publish --provenance --access=public --tag=$NPM_ELEVENTY_PUBLISH_TAG $DRY_RUN \
	|| { echo 'Release error: @11ty/eleventy failed.'; FAILED=1; }

# workspace: packages/browser (explicit build because ignore-scripts skips prepare)
npm run build --workspace=packages/browser \
	&& node packages/browser/update-package-json.js \
	&& npm stage publish --workspace=packages/browser --provenance --access=public --tag=$NPM_ELEVENTY_PUBLISH_TAG $DRY_RUN \
	|| { echo 'Release error: packages/browser failed.'; FAILED=1; }

# workspace: packages/build-awesome (re-uses the root README)
npm run typescript --workspace=packages/build-awesome \
	&& cp README.md packages/build-awesome/README.md \
	&& mkdir -p packages/build-awesome/docs/ \
	&& cp -R docs/*.png packages/build-awesome/docs/ \
	&& node packages/build-awesome/update-package-json.js \
	&& npm stage publish --workspace=packages/build-awesome --provenance --access=public --tag=$NPM_BUILDAWESOME_PUBLISH_TAG $DRY_RUN \
	|| { echo 'Release error: packages/build-awesome failed.'; FAILED=1; }

exit $FAILED
