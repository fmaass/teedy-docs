package com.sismics.docs.core.exception;

/**
 * Thrown when a tag cannot be created because its parent does not exist, or was deleted or merged
 * away before the creation got the parent's row lock. Raised by
 * {@link com.sismics.docs.core.util.TagCreationUtil#createTag}.
 *
 * <p>A dedicated type outside {@code com.sismics.docs.core.dao} for the reasons given on
 * {@link InactiveOwnerException}.</p>
 */
public class ParentTagNotFoundException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    /**
     * @param message Which parent was not found
     */
    public ParentTagNotFoundException(String message) {
        super(message);
    }
}
