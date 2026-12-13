import type { ReactNode } from 'react';
import { api } from '@convex/_generated/api';
import type { Id, TableNames } from '@convex/_generated/dataModel';
import { INBOX_STATES, storedInbox } from '@convex/lib/inboxState';
import { convexId } from '$lib/convex-id';
import {
	ConvexProviderWithAuth,
	ConvexReactClient,
	type AuthTokenFetcher,
	type MutationOptions,
	type Watch,
	type WatchQueryOptions
} from 'convex/react';
import type { OptimisticLocalStore, PaginationStatus } from 'convex/browser';
import {
	getFunctionName,
	type ArgsAndOptions,
	type FunctionArgs,
	type FunctionReference,
	type FunctionReference_future,
	type FunctionReturnType,
	type OptionalRestArgs,
	type SystemTableNames
} from 'convex/server';

export function fixtureId<Table extends TableNames | SystemTableNames>(value: string): Id<Table> {
	return convexId<Table>().parse(value);
}

type QueryReference = FunctionReference<'query'> | FunctionReference_future<'query'>;

type MutationReference = FunctionReference<'mutation'> | FunctionReference_future<'mutation'>;

type ActionReference = FunctionReference<'action'> | FunctionReference_future<'action'>;

type FixtureReader = {
	read: <Result>() => Result;
};

function fixtureReader<Value>(value: Value): FixtureReader {
	const read = <Result,>(): Result => {
		// oxlint-disable-next-line typescript/consistent-type-assertions -- fixtures are keyed by function name, so TypeScript cannot tie the stored value to the reference that reads it.
		return value as Value & Result;
	};

	return { read };
}

// Mirrors the PaginatedWatch interface convex/react declares internally.
type PaginatedWatch<Item> = {
	onUpdate(callback: () => void): () => void;
	localQueryResult(): PaginatedResult<Item> | undefined;
};

type PaginatedResult<Item> = {
	results: Item[];
	status: PaginationStatus;
	loadMore: (numItems: number) => boolean;
};

type PaginatedOptions = {
	initialNumItems: number;
	id: number;
};

export class ConvexTestClient extends ConvexReactClient {
	#queryHandlers = new Map<string, FixtureReader>();
	#paginatedFixtures = new Map<string, FixtureReader>();
	#actionHandlers = new Map<string, FixtureReader>();
	#mutationHandlers = new Map<string, FixtureReader>();
	#queryListeners = new Map<string, Set<() => void>>();

	constructor() {
		super('https://fixtures.invalid');
	}

	isSubscribed(query: QueryReference): boolean {
		return (this.#queryListeners.get(getFunctionName(query))?.size ?? 0) > 0;
	}

	registerQuery<Query extends QueryReference>(
		query: Query,
		result: FunctionReturnType<Query>
	): void {
		this.handleQuery(query, () => result);
	}

	registerPaginatedQuery<Query extends QueryReference>(
		query: Query,
		page: FunctionReturnType<Query>['page']
	): void {
		this.handlePaginatedQuery(query, () => page);
	}

	handlePaginatedQuery<Query extends QueryReference>(
		query: Query,
		handler: (args: FunctionArgs<Query>) => FunctionReturnType<Query>['page']
	): void {
		const name = getFunctionName(query);
		this.#paginatedFixtures.set(name, fixtureReader(handler));
		this.#queryListeners.get(name)?.forEach((listener) => listener());
	}

	/** Serves `rows` from the inbox section each one belongs to. */
	registerInbox(rows: FunctionReturnType<typeof api.inbox.list>['page']): void {
		this.handleQuery(api.inbox.overview, ({ repositoryKeys }) =>
			INBOX_STATES.map((state) => ({
				state,
				rows: rows.filter(
					(row) => repositoryKeys.includes(row.repositoryKey) && storedInbox(row).state === state
				),
				canLoadMore: false,
				continueCursor: null
			}))
		);
	}

	handleQuery<Query extends QueryReference>(
		query: Query,
		handler: (args: FunctionArgs<Query>) => FunctionReturnType<Query>
	): void {
		const name = getFunctionName(query);
		this.#queryHandlers.set(name, fixtureReader(handler));
		this.#queryListeners.get(name)?.forEach((listener) => listener());
	}

	registerAction<Action extends ActionReference>(
		action: Action,
		result: FunctionReturnType<Action>
	): void {
		this.handleAction(action, async () => result);
	}

	registerMutation<Mutation extends MutationReference>(
		mutation: Mutation,
		result: FunctionReturnType<Mutation> | Promise<FunctionReturnType<Mutation>>
	): void {
		this.handleMutation(mutation, () => result);
	}

	handleMutation<Mutation extends MutationReference>(
		mutation: Mutation,
		handler: (
			args: FunctionArgs<Mutation>
		) => FunctionReturnType<Mutation> | Promise<FunctionReturnType<Mutation>>
	): void {
		this.#mutationHandlers.set(getFunctionName(mutation), fixtureReader(handler));
	}

	handleAction<Action extends ActionReference>(
		action: Action,
		handler: (args: FunctionArgs<Action>) => Promise<FunctionReturnType<Action>>
	): void {
		this.#actionHandlers.set(getFunctionName(action), fixtureReader(handler));
	}

	override watchQuery<Query extends QueryReference>(
		query: Query,
		...argsAndOptions: ArgsAndOptions<Query, WatchQueryOptions>
	): Watch<FunctionReturnType<Query>> {
		const name = getFunctionName(query);

		return {
			onUpdate: (callback) => this.#listen(name, callback),
			localQueryResult: () => this.#queryHandler(query)?.(argsAndOptions[0] ?? {}),
			journal: () => undefined
		};
	}

	#queryHandler<Query extends QueryReference>(query: Query) {
		return this.#queryHandlers
			.get(getFunctionName(query))
			?.read<(args: FunctionArgs<Query>) => FunctionReturnType<Query>>();
	}

	#listen(name: string, callback: () => void) {
		let listeners = this.#queryListeners.get(name);

		if (!listeners) {
			listeners = new Set();
			this.#queryListeners.set(name, listeners);
		}

		listeners.add(callback);

		return () => {
			listeners.delete(callback);
		};
	}

	watchPaginatedQuery<Query extends QueryReference>(
		query: Query,
		args: FunctionArgs<Query>,
		options: PaginatedOptions
	): PaginatedWatch<FunctionReturnType<Query>['page'][number]> {
		void options;
		const name = getFunctionName(query);

		return {
			onUpdate: (callback) => this.#listen(name, callback),
			localQueryResult: () => {
				const page = this.#paginatedFixtures
					.get(name)
					?.read<(args: FunctionArgs<Query>) => FunctionReturnType<Query>['page']>()(args);

				return page ? { results: page, status: 'Exhausted', loadMore: () => false } : undefined;
			}
		};
	}

	override query<Query extends QueryReference>(
		query: Query,
		...args: OptionalRestArgs<Query>
	): Promise<FunctionReturnType<Query>> {
		const handler = this.#queryHandler(query);

		if (!handler) throw new Error(`No query fixture registered for ${getFunctionName(query)}`);

		return Promise.resolve(handler(args[0] ?? {}));
	}

	override mutation<Mutation extends MutationReference>(
		mutation: Mutation,
		...argsAndOptions: ArgsAndOptions<Mutation, MutationOptions<FunctionArgs<Mutation>>>
	): Promise<FunctionReturnType<Mutation>> {
		const [args, options] = argsAndOptions;
		const name = getFunctionName(mutation);

		const handler = this.#mutationHandlers
			.get(name)
			?.read<
				(
					args: FunctionArgs<Mutation>
				) => FunctionReturnType<Mutation> | Promise<FunctionReturnType<Mutation>>
			>();

		if (!handler) throw new Error(`No mutation fixture registered for ${name}`);

		options?.optimisticUpdate?.(this.#localStore, args ?? {});

		return Promise.resolve(handler(args ?? {}));
	}

	#localStore: OptimisticLocalStore = {
		getQuery: (query, ...args) => this.#queryHandler(query)?.(args[0] ?? {}),
		getAllQueries: () => [],
		setQuery: (query, _args, value) => {
			if (value !== undefined) this.registerQuery(query, value);
		}
	};

	override action<Action extends ActionReference>(
		action: Action,
		...args: OptionalRestArgs<Action>
	): Promise<FunctionReturnType<Action>> {
		const name = getFunctionName(action);

		const handler = this.#actionHandlers
			.get(name)
			?.read<(args: FunctionArgs<Action>) => Promise<FunctionReturnType<Action>>>();

		if (!handler) throw new Error(`No action fixture registered for ${name}`);

		return handler(args[0] ?? {});
	}

	override setAuth(
		fetchToken: AuthTokenFetcher,
		onChange?: (isAuthenticated: boolean) => void
	): void {
		void fetchToken;
		onChange?.(true);
	}

	override clearAuth(): void {}
}

const fetchTestAccessToken = async () => 'test-access-token';

function useTestAuth() {
	return { isLoading: false, isAuthenticated: true, fetchAccessToken: fetchTestAccessToken };
}

export function ConvexTestProvider({
	client,
	children
}: {
	client: ConvexTestClient;
	children: ReactNode;
}) {
	return (
		<ConvexProviderWithAuth client={client} useAuth={useTestAuth}>
			{children}
		</ConvexProviderWithAuth>
	);
}
