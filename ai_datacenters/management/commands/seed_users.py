"""Create the test accounts a grader needs and the Editor role.

- admin: superuser, every permission (also delete) and the Django admin.
- editor: in the Editor group, may add and change data centers on the map.
- demo: a plain account that may only read.
"""

import os

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand, CommandError

EDITOR_GROUP = "Editor"
EDITOR_PERMISSIONS = ["add_datacenter", "change_datacenter"]

ACCOUNTS = [
    # username, password env variable, role
    ("admin", "SEED_ADMIN_PASSWORD", "superuser"),
    ("editor", "SEED_EDITOR_PASSWORD", EDITOR_GROUP),
    ("demo", "SEED_DEMO_PASSWORD", None),
]


class Command(BaseCommand):
    help = "Create the Editor group and the admin, editor and demo accounts if they do not exist yet."

    def handle(self, *args, **options):
        editors = self.editor_group()
        User = get_user_model()
        for username, env_var, role in ACCOUNTS:
            if User.objects.filter(username=username).exists():
                self.stdout.write(f"User '{username}' exists; leaving it unchanged.")
                continue
            password = os.environ.get(env_var)
            if not password:
                raise CommandError(f"Set {env_var} to create the '{username}' account.")
            if role == "superuser":
                User.objects.create_superuser(username=username, password=password)
            else:
                user = User.objects.create_user(username=username, password=password)
                if role == EDITOR_GROUP:
                    user.groups.add(editors)
            self.stdout.write(self.style.SUCCESS(f"Created user '{username}'."))

    def editor_group(self):
        """The Editor group with exactly its permissions (set on every run)."""
        group, _ = Group.objects.get_or_create(name=EDITOR_GROUP)
        permissions = Permission.objects.filter(
            content_type__app_label="ai_datacenters", codename__in=EDITOR_PERMISSIONS
        )
        if permissions.count() != len(EDITOR_PERMISSIONS):
            raise CommandError("Run migrate first: the data center permissions do not exist yet.")
        group.permissions.set(permissions)
        return group
