package com.sismics.docs.core.util.action;

import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.criteria.TagCriteria;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.dao.dto.TagDto;

import jakarta.json.JsonObject;
import java.util.List;
import java.util.Set;

/**
 * Action to add a tag.
 *
 * @author bgamard
 */
public class AddTagAction extends TagAction {
    @Override
    public void execute(DocumentDto documentDto, JsonObject action) {
        if (action.getString("tag") == null) {
            return;
        }

        TagDao tagDao = new TagDao();
        List<TagDto> tagAddDtoList = tagDao.findByCriteria(new TagCriteria().setId(action.getString("tag")), null);
        if (tagAddDtoList.isEmpty()) {
            // The tag has been deleted since the route model creation
            return;
        }

        // Add only, with no existing link removable: synchronizing to a list read here would drop
        // the target a concurrent tag merge has just put on the document. A tag merged away in the
        // meantime is skipped like one that was already deleted above.
        tagDao.updateTagList(documentDto.getId(), Set.of(tagAddDtoList.get(0).getId()), Set.of());
    }
}
