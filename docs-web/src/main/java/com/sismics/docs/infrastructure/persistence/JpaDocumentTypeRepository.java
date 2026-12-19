package com.sismics.docs.infrastructure.persistence;

import com.sismics.docs.application.documenttype.DocumentTypeNotFoundException;
import com.sismics.docs.application.documenttype.DocumentTypeRepository;
import com.sismics.docs.application.documenttype.DocumentTypeView;
import com.sismics.docs.application.documenttype.SaveDocumentTypeCommand;
import com.sismics.docs.core.dao.DocumentTypeDao;
import com.sismics.docs.core.dao.MetadataDao;
import com.sismics.docs.core.model.jpa.DocumentType;
import com.sismics.docs.core.model.jpa.DocumentTypeMetadata;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Persistence adapter for document types over the DAOs.
 */
public class JpaDocumentTypeRepository implements DocumentTypeRepository {
    @Override
    public List<DocumentTypeView> findAll() {
        DocumentTypeDao dao = new DocumentTypeDao();
        Map<String, List<DocumentTypeView.Field>> fields = new HashMap<>();
        for (DocumentTypeMetadata link : dao.findAllMetadata()) {
            fields.computeIfAbsent(link.getDocumentTypeId(), id -> new ArrayList<>())
                    .add(new DocumentTypeView.Field(link.getMetadataId(), link.isRequired()));
        }
        return dao.findAll().stream()
                .map(type -> new DocumentTypeView(type.getId(), type.getName(), type.getIcon(), type.getOrder(),
                        fields.getOrDefault(type.getId(), List.of())))
                .toList();
    }

    @Override
    public boolean isActiveMetadata(String metadataId) {
        return new MetadataDao().getActiveById(metadataId) != null;
    }

    @Override
    public boolean isNameTaken(String name, String exceptId) {
        return new DocumentTypeDao().isNameTaken(name, exceptId);
    }

    @Override
    public String create(SaveDocumentTypeCommand command) {
        DocumentTypeDao dao = new DocumentTypeDao();
        DocumentType type = new DocumentType()
                .setName(command.name())
                .setIcon(command.icon())
                .setOrder(command.order() != null ? command.order() : dao.getNextOrder());
        String id = dao.create(type, command.actorUserId());
        if (command.metadata() != null) {
            dao.replaceMetadata(id, toLinks(command.metadata()));
        }
        return id;
    }

    @Override
    public void update(String id, SaveDocumentTypeCommand command) {
        DocumentTypeDao dao = new DocumentTypeDao();
        DocumentType type = dao.getByIdForUpdate(id);
        if (type == null) {
            throw new DocumentTypeNotFoundException();
        }
        type.setName(command.name());
        if (command.iconProvided()) {
            type.setIcon(command.icon());
        }
        if (command.order() != null) {
            type.setOrder(command.order());
        }
        dao.update(type, command.actorUserId());
        if (command.metadata() != null) {
            dao.replaceMetadata(id, toLinks(command.metadata()));
        }
    }

    @Override
    public long delete(String id, String actorUserId) {
        return new DocumentTypeDao().delete(id, actorUserId).orElseThrow(DocumentTypeNotFoundException::new);
    }

    private static List<DocumentTypeMetadata> toLinks(List<DocumentTypeView.Field> fields) {
        return fields.stream()
                .map(field -> new DocumentTypeMetadata()
                        .setMetadataId(field.metadataId())
                        .setRequired(field.required()))
                .toList();
    }
}
