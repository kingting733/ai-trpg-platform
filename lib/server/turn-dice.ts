import { createHmac } from "crypto";

/**
 * The dice of ONE player's turn: the same room, round and player always throw
 * the same numbers. When the storyteller fails, the whole turn is undone and the
 * player sends it again — after having seen the first throw. Without this, a bad
 * roll could be thrown again for free. Derived from a server secret rather than
 * stored, so nobody can look the next throw up in the room's data.
 */
export function turnDice(roomId: string, round: number, playerId: string): () => number {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) {
    console.error("[turn:dice] no server secret; a retried turn may throw different dice");
    return Math.random;
  }
  let i = 0;
  return () => createHmac("sha256", secret).update(`turn-dice:${roomId}:${round}:${playerId}:${i++}`).digest().readUIntBE(0, 6) / 2 ** 48;
}
