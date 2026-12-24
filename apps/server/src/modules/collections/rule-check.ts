/**
 * Asks the rules module, which imports this one, whether a list's own rules
 * still pick an item. Provided there and looked up at run time.
 */
export abstract class RuleCheck {
  /** Throws when the answer is not certain, such as a value it could not read. */
  abstract stillMatches(
    collectionId: number,
    mediaServerId: string,
  ): Promise<boolean>;
}
