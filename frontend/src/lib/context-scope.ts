export function fingerprintContextScope(scope: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < scope.length; index += 1) {
    hash ^= BigInt(scope.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `${scope.length}-${hash.toString(16)}`;
}
