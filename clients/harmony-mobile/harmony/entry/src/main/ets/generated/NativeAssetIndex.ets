/** HAP-owned resource allowlist; generated from local sources, never from guest paths. */
export class NativeAssetEntry {
  name: string
  bytes: number
  sha256: string
  constructor(name: string, bytes: number, sha256: string) { this.name = name; this.bytes = bytes; this.sha256 = sha256 }
}
export const nativeAssets: NativeAssetEntry[] = [
  new NativeAssetEntry("native-offline-core.js", 805617, "c4b0e41d0b07fc8bd64cc61688baaae3c9a27aa75922f91633202c45e998db82"),
  new NativeAssetEntry("native-policy.json", 1446, "f6b7091a48823d9b0e91d25496b7d32760978f9e49cd6fa9de463af3920187e0"),
  new NativeAssetEntry("native-runtime-placeholder.html", 161, "a2cbf89341fda82f3fe093009d8843473efa908656873ebae624e55deb67f11c"),
  new NativeAssetEntry('product-rich-document.js', 920963, '34a83f4a83d9fd3c1910fa21f28d559fad77401c2cc0c6bb4611a2b6fd914164'),
  new NativeAssetEntry('workspace-document.js', 829301, 'aa7a66341407dd095703976213454e2ad38aa851ebce9c1896671106faba5730'),
  new NativeAssetEntry('workspace-rich-document.js', 766017, 'de1704aadc7b769e64a221ae0ebb612d4044c7c3b202657bade3eeab1467bf78'),
]
