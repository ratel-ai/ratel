import sodium from "libsodium-wrappers";

/**
 * Seals a secret with the repository's public key (a libsodium sealed box, base64), as GitHub's
 * Actions secrets API asks. Only the holder of the private key (GitHub) can open it.
 */
export async function sealSecret(value: string, publicKey: string): Promise<string> {
  await sodium.ready;
  const sealed = sodium.crypto_box_seal(
    sodium.from_string(value),
    sodium.from_base64(publicKey, sodium.base64_variants.ORIGINAL),
  );
  return sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL);
}
