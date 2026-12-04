# The Lambda ZIP contains runtime code and production dependencies only.
.PHONY: build-ChatFunction
build-ChatFunction:
	mkdir -p "$(ARTIFACTS_DIR)/src"
	cp package.json package-lock.json "$(ARTIFACTS_DIR)"
	find src -maxdepth 1 -type f -name '*.mjs' ! -name 'demo.mjs' -exec cp {} "$(ARTIFACTS_DIR)/src/" \;
	cd "$(ARTIFACTS_DIR)" && npm ci --omit=dev --ignore-scripts
