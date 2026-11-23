"""Add configurable Lucide icon column to control_tools."""

from alembic import op

revision = "0046_control_tool_icons"
down_revision = "0045_office_template_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE control_tools ADD COLUMN IF NOT EXISTS icon TEXT;

        UPDATE control_tools
        SET icon = CASE id
            WHEN 'builtin:calculator' THEN 'Calculator'
            WHEN 'builtin:get_current_time' THEN 'Clock'
            WHEN 'builtin:present' THEN 'ChartColumn'
            WHEN 'builtin:web_search' THEN 'Search'
            WHEN 'builtin:web_fetch' THEN 'Globe'
            WHEN 'builtin:create_document' THEN 'FileText'
            WHEN 'builtin:create_spreadsheet' THEN 'FileSpreadsheet'
            WHEN 'builtin:create_presentation' THEN 'Presentation'
            WHEN 'builtin:run_python' THEN 'CodeXml'
            WHEN 'builtin:ask_user_question' THEN 'MessageCircleQuestion'
            WHEN 'builtin:write_todos' THEN 'ListTodo'
            WHEN 'builtin:local_workspace' THEN 'FolderOpen'
            WHEN 'mcp:mock-mes:get_work_order' THEN 'ClipboardList'
            WHEN 'mcp:knowledge-mcp:search_knowledge' THEN 'BookOpenText'
            ELSE icon
        END
        WHERE icon IS NULL;
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE control_tools DROP COLUMN IF EXISTS icon;
    """)
