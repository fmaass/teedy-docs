package com.sismics.docs.core.util.action;

import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.dto.DocumentDto;

import jakarta.json.JsonObject;
import java.util.Set;

/**
 * Action to remove a tag.
 *
 * @author bgamard
 */
public class RemoveTagAction extends TagAction {
    @Override
    public void execute(DocumentDto documentDto, JsonObject action) {
        if (action.getString("tag") == null) {
            return;
        }

        // Remove only: synchronizing to a list read here would drop the target a concurrent tag
        // merge has just put on the document.
        new TagDao().removeTagLinks(documentDto.getId(), Set.of(action.getString("tag")));
    }
}
