import { err } from "neverthrow";
import { missingImage, type ConversationDependencies } from "../domain/ports";

const ulid = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export function readImage(id: string, imageId: string, deps: ConversationDependencies) {
  if (!ulid.test(imageId)) return err(missingImage);
  const image = deps.images.read(id, imageId);
  if (image.isOk() || image.error.code === "internal") return image;
  const conversation = deps.repository.conversation(id);
  if (conversation?.kind !== "thread" || conversation.parentConversationId === null) return image;
  return deps.images.read(conversation.parentConversationId, imageId);
}
