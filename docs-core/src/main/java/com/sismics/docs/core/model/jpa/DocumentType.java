package com.sismics.docs.core.model.jpa;

import com.google.common.base.MoreObjects;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.util.Date;

/**
 * A kind of document defined by an administrator, such as "Invoice". Not the Dublin Core type, which is
 * free text on the document itself.
 */
@Entity
@Table(name = "T_DOCUMENT_TYPE")
public class DocumentType implements Loggable {
    /**
     * Document type ID.
     */
    @Id
    @Column(name = "DTY_ID_C", length = 36)
    private String id;

    /**
     * Name.
     */
    @Column(name = "DTY_NAME_C", length = 50, nullable = false)
    private String name;

    /**
     * Icon, in the format of a tag icon (see {@link TagIcon}), or null.
     */
    @Column(name = "DTY_ICON_C", length = 64)
    private String icon;

    /**
     * Position in the list of types.
     */
    @Column(name = "DTY_ORDER_N", nullable = false)
    private int order;

    public String getId() {
        return id;
    }

    public DocumentType setId(String id) {
        this.id = id;
        return this;
    }

    public String getName() {
        return name;
    }

    public DocumentType setName(String name) {
        this.name = name;
        return this;
    }

    public String getIcon() {
        return icon;
    }

    public DocumentType setIcon(String icon) {
        this.icon = icon;
        return this;
    }

    public int getOrder() {
        return order;
    }

    public DocumentType setOrder(int order) {
        this.order = order;
        return this;
    }

    /**
     * Always null: a type is deleted for good, never marked as deleted.
     */
    @Override
    public Date getDeleteDate() {
        return null;
    }

    @Override
    public String toString() {
        return MoreObjects.toStringHelper(this)
                .add("id", id)
                .add("name", name)
                .add("icon", icon)
                .add("order", order)
                .toString();
    }

    @Override
    public String toMessage() {
        return name;
    }
}
