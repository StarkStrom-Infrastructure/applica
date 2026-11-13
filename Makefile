# Local equivalent of the CI quality job: `make check`
.PHONY: check lint typecheck test
check: lint typecheck test

lint:
	cd backend && bun run lint
	cd frontend && bun run lint

typecheck:
	cd backend && bunx tsc --noEmit
	-cd frontend && bun run typecheck  # known errors, not blocking yet

test:
	cd backend && bun run test:isolated
	cd frontend && bun test
