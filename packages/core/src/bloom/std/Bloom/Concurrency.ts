// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { actorQueue as __extern0$actorQueue, awaitAll as __extern0$awaitAll, channel as __extern0$channel, isCancellation as __extern0$isCancellation, refreshRun as __extern0$refreshRun, settlesWithin as __extern0$settlesWithin, sleepMs as __extern0$sleepMs, spawn as __extern0$spawn } from "./runtime.js";
import { type Duration, Duration$milliseconds } from "./Time.js";
export async function sleepMs(ms: number, signal: AbortSignal | undefined): Promise<void> {
	await __extern0$sleepMs(ms, signal);
}
export function spawn<T>(work: (p0: AbortSignal) => Promise<T>): any {
	return __extern0$spawn(work);
}
export async function awaitAll<T>(values: readonly Promise<any>[]): Promise<readonly T[]> {
	return await __extern0$awaitAll(values) satisfies readonly T[];
}
export function isCancellation(error: Error): boolean {
	return __extern0$isCancellation(error) satisfies boolean;
}
export function channel<T>(): any {
	return __extern0$channel();
}
export function refreshRun(state: readonly [boolean, (value: boolean) => void], action: () => Promise<void>): readonly [boolean, (value: boolean) => void] {
	return __extern0$refreshRun(state, action) satisfies readonly [boolean, (value: boolean) => void];
}
export async function settlesWithin<T>(ms: number, handle: any): Promise<boolean> {
	return await __extern0$settlesWithin(ms, handle) satisfies boolean;
}
export async function actorQueue<
	A,
	T
>(actor: A, work: () => Promise<T>): Promise<T> {
	return await __extern0$actorQueue(actor, work) satisfies T;
}
export async function actorQueueSync<
	A,
	T
>(actor: A, work: () => T): Promise<T> {
	return await __extern0$actorQueue(actor, work) satisfies T;
}
export type TaskSignal = AbortSignal;
export type TaskHandle<T> = any;
export type Pending<T> = Promise<any>;
export type Channel<T> = any;
export async function sleep(duration: Duration, cancellation: AbortSignal | undefined = undefined): Promise<void> {
	await sleepMs(Duration$milliseconds(duration), cancellation);
}
export function isCancelled(error: Error): boolean {
	return isCancellation(error);
}
export interface TimeoutError {
	readonly duration: Duration;
}
export async function withTimeout<T>(duration: Duration, work: (p0: AbortSignal) => Promise<T>): Promise<T> {
	const running = Task$$run(work);
	const settled = await settlesWithin(Duration$milliseconds(duration), running.handle);
	if (!settled) {
		Task$cancel(running);
		throw { duration };
	}
	return await Task$value(running);
}
export interface Task<Success> {
	readonly handle: any;
}
export function Task$$run<Success>(work: (p0: AbortSignal) => Promise<Success>): Task<Success> {
	return { handle: spawn(work) };
}
export function Task$cancel<Success>(self: Task<Success>): void {
	self.handle.cancel();
}
export async function Task$value<Success>(self: Task<Success>): Promise<Success> {
	const pending: Promise<any> = self.handle.value;
	return await pending satisfies Success;
}
export function Task$isCancelled<Success>(self: Task<Success>): boolean {
	return self.handle.signal.aborted satisfies boolean;
}
export interface TaskGroup<Element> {
	readonly tasks: readonly Task<Element>[];
}
export function TaskGroup$$start<Element>(works: readonly ((p0: AbortSignal) => Promise<Element>)[]): TaskGroup<Element> {
	return { tasks: works.map(($0: (p0: AbortSignal) => Promise<Element>) => Task$$run($0)) };
}
export function TaskGroup$$map<
	Element,
	T
>(items: readonly T[], transform: (p0: T) => Promise<Element>): TaskGroup<Element> {
	return { tasks: items.map((item: T) => Task$$run(async (_: AbortSignal) => await transform(item))) };
}
export async function TaskGroup$values<Element>(self: TaskGroup<Element>): Promise<readonly Element[]> {
	const pending: readonly Promise<any>[] = self.tasks.map(($0: Task<Element>) => $0.handle.value);
	try {
		return await awaitAll(pending);
	} catch ($error) {
		const error = $error as Error;
		{
			TaskGroup$cancelAll(self);
			throw error;
		}
	}
}
export function TaskGroup$cancelAll<Element>(self: TaskGroup<Element>): void {
	for (const each of self.tasks) {
		Task$cancel(each);
	}
}
export interface AsyncStream<Element> {
	readonly channel: any;
}
export function AsyncStream$$make<Element>(): AsyncStream<Element> {
	return { channel: channel() };
}
export function AsyncStream$yield<Element>(self: AsyncStream<Element>, value: Element): void {
	self.channel.send(value);
}
export function AsyncStream$finish<Element>(self: AsyncStream<Element>): void {
	self.channel.finish();
}
export function AsyncStream$subscribe<Element>(self: AsyncStream<Element>, each: (p0: Element) => void, onFinish: () => void = () => {}): () => void {
	return self.channel.listen(each, onFinish) satisfies () => void;
}
export async function actorIsolated<
	A,
	T
>(actor: A, work: () => T): Promise<T> {
	return await actorQueueSync(actor, work);
}
export async function actorIsolatedThrowing<
	A,
	T
>(actor: A, work: () => T): Promise<T> {
	return await actorQueueSync(actor, work);
}
export async function actorIsolatedAsync<
	A,
	T
>(actor: A, work: () => Promise<T>): Promise<T> {
	return await actorQueue(actor, work);
}
export async function actorIsolatedAsyncThrowing<
	A,
	T
>(actor: A, work: () => Promise<T>): Promise<T> {
	return await actorQueue(actor, work);
}
export function refreshAction(state: readonly [boolean, (value: boolean) => void], action: () => Promise<void>): readonly [boolean, (value: boolean) => void] {
	return refreshRun(state, action);
}
