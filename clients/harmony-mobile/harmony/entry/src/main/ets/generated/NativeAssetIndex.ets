/** HAP-owned resource allowlist; generated from local sources, never from guest paths. */
export class NativeAssetEntry {
  name: string
  bytes: number
  sha256: string
  constructor(name: string, bytes: number, sha256: string) { this.name = name; this.bytes = bytes; this.sha256 = sha256 }
}
export const nativeAssets: NativeAssetEntry[] = [
  new NativeAssetEntry("native-offline-core.js", 806803, "d1b1c0bc7cbbf59c497d5534bad98eed236478aaa453c9c2dc340f9d636cb5ff"),
  new NativeAssetEntry("native-policy.json", 1446, "f6b7091a48823d9b0e91d25496b7d32760978f9e49cd6fa9de463af3920187e0"),
  new NativeAssetEntry("native-runtime-placeholder.html", 161, "a2cbf89341fda82f3fe093009d8843473efa908656873ebae624e55deb67f11c"),
  new NativeAssetEntry('product-rich-document.js', 922526, '49f8a8748ad33c70a1354eb1c8e570d5ab3d299943bff6f06ed6cd9088f3889e'),
  new NativeAssetEntry('workspace-document.js', 830665, '267b5d91b2de199a7dfefe17837fb3dd03e427ab9593877d98923b83e827b01e'),
  new NativeAssetEntry('workspace-rich-document.js', 767299, 'ed12985658b23432531732fe43fdc83667e719c115fb226643582efda662bad4'),
]
